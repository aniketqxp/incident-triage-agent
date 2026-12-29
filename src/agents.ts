// The AI investigators. Each one sees only observed evidence (traffic
// counts, the deploy log, diffs) — never the injected fault itself.

import type { Deploy } from './scenarios.ts';

// Model routing: each role gets the model that fits its job.
const LARGE = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const ROUTES = {
  Traffic: '@cf/mistralai/mistral-small-3.1-24b-instruct', // has to compare counts across tables
  Deploy: '@cf/meta/llama-3.1-8b-instruct-fast', // short log, timing only
  Code: '@cf/qwen/qwen2.5-coder-32b-instruct', // reads diffs
  Coordinator: LARGE, // weighs findings, returns JSON
  // Deliberately not the Code or Coordinator model, so its check is independent.
  Reviewer: '@cf/mistralai/mistral-small-3.1-24b-instruct'
};

export interface Finding {
  text: string;
  model: string;
}

export interface Count {
  value: string;
  visits: number;
  failures: number;
}

export interface Breakdown {
  windowSeconds: number;
  totalVisits: number;
  totalFailures: number;
  reporters: number;
  firstFailureTs: number;
  byCity: Count[];
  byBrowser: Count[];
  byRoute: Count[];
  errors: Array<{ error: string; count: number }>;
}

export interface Conclusion {
  probable_cause: string;
  /** A deploy version, or 'none' when no deploy explains the failure. */
  suspect_version: string;
  recommendation: string;
  model: string;
}

export interface Review extends Finding {
  verdict: 'yes' | 'partly' | 'no';
}

/** Runs the role's routed model; if it errors or returns nothing, retries on the large model. */
async function ask(ai: any, model: string, system: string, user: string): Promise<Finding> {
  const input = {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    max_tokens: 220
  };
  try {
    const text = String((await ai.run(model, input)).response ?? '').trim();
    if (text) return { text, model };
  } catch (err) {
    if (model === LARGE) throw err;
  }
  return { text: String((await ai.run(LARGE, input)).response ?? '').trim(), model: LARGE };
}

function table(title: string, rows: Count[]): string {
  const lines = rows.map((r) => `  ${r.value}: ${r.failures} failed of ${r.visits} visits`);
  return `${title}\n${lines.join('\n')}`;
}

function deployLog(deploys: Deploy[], firstFailureTs: number, withDiffs: boolean): string {
  return deploys
    .filter((d) => !d.rolled_back)
    .map((d) => {
      const delta = Math.round((firstFailureTs - d.ts) / 1000);
      const when = delta >= 0 ? `${delta}s before the first failure` : `${-delta}s after the first failure`;
      const head = `${d.version} by ${d.author}, deployed ${when}: ${d.summary}`;
      return withDiffs ? `${head}\n${d.diff}` : head;
    })
    .join(withDiffs ? '\n\n' : '\n');
}

export function trafficAgent(ai: any, b: Breakdown): Promise<Finding> {
  return ask(
    ai,
    ROUTES.Traffic,
    `You are the Traffic Agent in an incident room. You are given failure counts for the last ${b.windowSeconds} seconds of user traffic.
In at most two sentences, state what the failing visits have in common and who is unaffected. Cite numbers from the data.
A city, browser or route is a common factor only if it accounts for nearly all failures; if failures are spread across a dimension, say that dimension does not matter.
Do not speculate about the cause.`,
    [
      `${b.totalFailures} failures in ${b.totalVisits} visits.`,
      table('By city:', b.byCity),
      table('By browser:', b.byBrowser),
      table('By route:', b.byRoute),
      'Errors:\n' + b.errors.map((e) => `  ${e.error}: ${e.count}`).join('\n')
    ].join('\n\n')
  );
}

export function deployAgent(ai: any, deploys: Deploy[], b: Breakdown): Promise<Finding> {
  return ask(
    ai,
    ROUTES.Deploy,
    `You are the Deploy Agent in an incident room. You are given the recent deploy log, with each deploy's timing relative to when failures began.
In at most two sentences, say which deploys are plausible suspects based on timing and description, naming versions.
If timing alone cannot separate two deploys, say so plainly.`,
    deployLog(deploys, b.firstFailureTs, false)
  );
}

export function codeAgent(ai: any, deploys: Deploy[], signature: string): Promise<Finding> {
  return ask(
    ai,
    ROUTES.Code,
    `You are the Code Agent in an incident room. You are given the diffs of recent deploys and the observed failure pattern.
In at most two sentences, name the one version whose diff could produce this failure and explain the mechanism.
If no diff explains it, say so.`,
    `Observed failure pattern: ${signature}\n\nDiffs:\n\n${deployLog(deploys, Date.now(), true)}`
  );
}

export async function coordinator(
  ai: any,
  deploys: Deploy[],
  signature: string,
  findings: Record<string, string>
): Promise<Conclusion> {
  const versions = deploys.filter((d) => !d.rolled_back).map((d) => d.version);
  const result = await ai.run(ROUTES.Coordinator, {
    messages: [
      {
        role: 'system',
        content: `You are the Incident Coordinator. Weigh the investigators' findings and decide the probable cause.
Return JSON: probable_cause (one or two sentences), suspect_version (one of: ${versions.join(', ')}, none),
recommendation (one sentence). Not every outage is caused by a deploy: if no deploy's change explains the
failure pattern, answer "none" and recommend escalating to the on-call engineer. If the findings disagree, say so.`
      },
      {
        role: 'user',
        content:
          `Failure pattern: ${signature}\n\n` +
          Object.entries(findings)
            .map(([agent, text]) => `${agent}: ${text}`)
            .join('\n\n')
      }
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        type: 'object',
        properties: {
          probable_cause: { type: 'string' },
          suspect_version: { type: 'string', enum: [...versions, 'none'] },
          recommendation: { type: 'string' }
        },
        required: ['probable_cause', 'suspect_version', 'recommendation']
      }
    },
    max_tokens: 300
  });
  // JSON mode returns an object on some models and a JSON string on others.
  const parsed = typeof result.response === 'string' ? JSON.parse(result.response) : result.response;
  return {
    probable_cause: String(parsed.probable_cause || ''),
    suspect_version: String(parsed.suspect_version || ''),
    recommendation: String(parsed.recommendation || ''),
    model: ROUTES.Coordinator
  };
}

/** Rates one deploy against the failure, from a different model that sees only that one diff. */
export async function reviewerAgent(ai: any, deploy: Deploy, signature: string): Promise<Review> {
  const finding = await ask(
    ai,
    ROUTES.Reviewer,
    `You are the Reviewer Agent in an incident room. Judge whether one deploy could have caused an outage.
Start your answer with exactly one word:
YES if the change shown would plausibly produce this error for these users: for example it points at something that is missing or not ready, or it changes behaviour for exactly the affected route, region or browser in a way that matches the error.
PARTLY if the change is in the affected area but nothing in it indicates why this error would occur.
NO if the change is unrelated to the affected route, region, browser or error.
Then give one short sentence of reasoning.`,
    `Observed failure pattern: ${signature}

Deploy ${deploy.version}: ${deploy.summary}
${deploy.diff}`
  );
  const word = finding.text.toUpperCase().match(/YES|PARTLY|NO/)?.[0];
  return { ...finding, verdict: word === 'YES' ? 'yes' : word === 'NO' ? 'no' : 'partly' };
}
