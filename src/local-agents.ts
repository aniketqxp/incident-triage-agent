// Deterministic local investigator mocks for the private exhibit mode.
// They read ONLY observed traffic counts, deploy timestamps, diffs, and the
// detected signature string — never the injected fault. No network or AI calls.

import type { Breakdown, Conclusion, Finding, Review } from './agents.ts';
import type { Deploy } from './scenarios.ts';

export const LOCAL_MODEL_TAG = 'local-deterministic-mock';

interface DiffAssessment {
  verdict: 'yes' | 'partly' | 'no';
  reason: string;
}

function assessDeployAgainstPattern(deploy: Deploy, signature: string): DiffAssessment {
  const pattern = signature.toLowerCase();
  const hay = `${deploy.summary}\n${deploy.diff}`.toLowerCase();

  // Payment gateway routing fault (e.g. Toronto /checkout + 502 payment-gateway)
  if (
    pattern.includes('payment-gateway') ||
    (pattern.includes('/checkout') && pattern.includes('502'))
  ) {
    if (hay.includes('pay-gw-pool-c') || (hay.includes('payment-routing') && hay.includes('ca-east'))) {
      return {
        verdict: 'yes',
        reason: 'Routes ca-east checkout traffic to unconfigured pool pay-gw-pool-c, matching the 502 upstream failure.'
      };
    }
  }

  // Safari /login redirect loop (e.g. SameSite=Strict, Partitioned cookie)
  if (pattern.includes('err_too_many_redirects') || (pattern.includes('safari') && pattern.includes('/login'))) {
    if (hay.includes('partitioned') && hay.includes('samesite') && hay.includes('/login')) {
      return {
        verdict: 'yes',
        reason: 'Adds Partitioned + SameSite=Strict on the login session cookie, which WebKit drops on cross-site redirect.'
      };
    }
  }

  // Search index missing (e.g. /search + index_not_found_exception)
  if (pattern.includes('index_not_found_exception') || (pattern.includes('/search') && pattern.includes('index'))) {
    if (hay.includes('products_v8') && (hay.includes('not yet run') || hay.includes('scheduled'))) {
      return {
        verdict: 'yes',
        reason: 'Switches search queries to products_v8 before the scheduled reindex job has run.'
      };
    }
  }

  // Partial overlap: deploy touches the affected route, but diff does not explain the error.
  const routes = ['/checkout', '/search', '/login', '/home'];
  for (const r of routes) {
    const bare = r.slice(1);
    if (pattern.includes(`route ${r}`) && (hay.includes(`/${bare}`) || hay.includes(`${bare}:`))) {
      return {
        verdict: 'partly',
        reason: `Touches ${r}, but the visible diff does not explain the reported error.`
      };
    }
  }

  return {
    verdict: 'no',
    reason: 'Change is unrelated to the affected route, city, browser, or error signature.'
  };
}

export function localTrafficAgent(b: Breakdown): Finding {
  const topCity = b.byCity[0];
  const topBrowser = b.byBrowser[0];
  const topRoute = b.byRoute[0];
  const topError = b.errors[0];
  const parts: string[] = [];

  if (topRoute && topRoute.failures / Math.max(1, b.totalFailures) >= 0.75) {
    parts.push(`route ${topRoute.value} (${topRoute.failures}/${topRoute.visits} failed)`);
  }
  if (topCity && topCity.failures / Math.max(1, b.totalFailures) >= 0.75) {
    parts.push(`city ${topCity.value} (${topCity.failures}/${topCity.visits} failed)`);
  }
  if (topBrowser && topBrowser.failures / Math.max(1, b.totalFailures) >= 0.75) {
    parts.push(`browser ${topBrowser.value} (${topBrowser.failures}/${topBrowser.visits} failed)`);
  }

  const scope = parts.length ? parts.join(', ') : 'multiple slices with no single dominant dimension';
  const errText = topError ? `${topError.error} (${topError.count} events)` : 'unknown error';
  return {
    text: `${b.totalFailures} of ${b.totalVisits} visits failed across ${b.reporters} synthetic users, concentrated in ${scope}. Dominant error: ${errText}.`,
    model: LOCAL_MODEL_TAG
  };
}

export function localDeployAgent(deploys: Deploy[], b: Breakdown): Finding {
  const recent = deploys
    .filter((d) => !d.rolled_back && d.ts >= b.firstFailureTs - 10 * 60_000)
    .sort((a, z) => z.ts - a.ts);

  if (!recent.length) {
    return {
      text: 'No live deploys landed within 10 minutes before the first failure.',
      model: LOCAL_MODEL_TAG
    };
  }
  if (recent.length === 1) {
    const d = recent[0];
    const delta = Math.max(0, Math.round((b.firstFailureTs - d.ts) / 1000));
    return {
      text: `${d.version} (${d.summary}) landed ${delta}s before the first failure.`,
      model: LOCAL_MODEL_TAG
    };
  }
  const names = recent.map((d) => `${d.version} (${Math.max(0, Math.round((b.firstFailureTs - d.ts) / 1000))}s prior)`);
  return {
    text: `Timing alone cannot separate ${names.join(' and ')}; both landed just before failures began.`,
    model: LOCAL_MODEL_TAG
  };
}

export function localCodeAgent(deploys: Deploy[], signature: string): Finding {
  const live = deploys.filter((d) => !d.rolled_back);
  const assessed = live.map((d) => ({ deploy: d, ...assessDeployAgainstPattern(d, signature) }));
  const strong = assessed.filter((a) => a.verdict === 'yes');
  if (strong.length === 1) {
    const winner = strong[0];
    return {
      text: `${winner.deploy.version} is the sole matching diff: ${winner.reason}`,
      model: LOCAL_MODEL_TAG
    };
  }
  if (strong.length > 1) {
    return {
      text: `Multiple diffs match: ${strong.map((s) => s.deploy.version).join(', ')}.`,
      model: LOCAL_MODEL_TAG
    };
  }
  const partial = assessed.filter((a) => a.verdict === 'partly');
  if (partial.length >= 1) {
    return {
      text: `No diff directly explains the error, though ${partial.map((p) => p.deploy.version).join(' and ')} touch the affected area.`,
      model: LOCAL_MODEL_TAG
    };
  }
  return {
    text: 'No live deploy diff explains the observed failure pattern.',
    model: LOCAL_MODEL_TAG
  };
}

export function localCoordinator(
  deploys: Deploy[],
  signature: string,
  _findings: Record<string, string>
): Conclusion {
  const live = deploys.filter((d) => !d.rolled_back);
  const assessed = live.map((d) => ({ deploy: d, ...assessDeployAgainstPattern(d, signature) }));
  const strong = assessed.filter((a) => a.verdict === 'yes');
  const partial = assessed.filter((a) => a.verdict === 'partly');

  if (strong.length === 1) {
    const s = strong[0];
    return {
      probable_cause: `${s.deploy.version} (${s.deploy.summary}) matches the observed failure pattern. ${s.reason}`,
      suspect_version: s.deploy.version,
      recommendation: `Propose simulated rollback of ${s.deploy.version} after independent review and human approval.`,
      model: LOCAL_MODEL_TAG
    };
  }
  if (partial.length >= 1) {
    const pick = partial[partial.length - 1];
    return {
      probable_cause: `Findings are ambiguous across ${partial.map((p) => p.deploy.version).join(' and ')}; neither diff confirms the error mechanism.`,
      suspect_version: pick.deploy.version,
      recommendation: 'Do not auto-rollback; route to human review or page the on-call engineer.',
      model: LOCAL_MODEL_TAG
    };
  }
  return {
    probable_cause: 'No live deploy explains the observed failure pattern; the fault appears external to recent releases.',
    suspect_version: 'none',
    recommendation: 'Escalate to the on-call engineer; do not roll back healthy deploys.',
    model: LOCAL_MODEL_TAG
  };
}

export function localReviewerAgent(deploy: Deploy, signature: string): Review {
  const result = assessDeployAgainstPattern(deploy, signature);
  const word = result.verdict.toUpperCase();
  return {
    verdict: result.verdict,
    text: `${word} — ${result.reason}`,
    model: LOCAL_MODEL_TAG
  };
}
