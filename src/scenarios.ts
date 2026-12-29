// Synthetic world for the demo: where the simulated users are, what they
// do, and the bad deploys that can be shipped. Everything here is made up.

export const CITIES = [
  { name: 'Toronto', lat: 43.65, lng: -79.38, users: 18 },
  { name: 'New York', lat: 40.71, lng: -74.01, users: 14 },
  { name: 'San Francisco', lat: 37.77, lng: -122.42, users: 10 },
  { name: 'Sao Paulo', lat: -23.55, lng: -46.63, users: 8 },
  { name: 'London', lat: 51.51, lng: -0.13, users: 14 },
  { name: 'Frankfurt', lat: 50.11, lng: 8.68, users: 9 },
  { name: 'Lagos', lat: 6.52, lng: 3.38, users: 6 },
  { name: 'Mumbai', lat: 19.08, lng: 72.88, users: 10 },
  { name: 'Singapore', lat: 1.35, lng: 103.82, users: 7 },
  { name: 'Tokyo', lat: 35.68, lng: 139.69, users: 8 },
  { name: 'Sydney', lat: -33.87, lng: 151.21, users: 6 }
];

export const BROWSERS = [
  { name: 'Chrome', weight: 50 },
  { name: 'Safari', weight: 22 },
  { name: 'Firefox', weight: 14 },
  { name: 'Edge', weight: 14 }
];

export const ROUTES = [
  { name: '/home', weight: 30 },
  { name: '/search', weight: 25 },
  { name: '/login', weight: 20 },
  { name: '/checkout', weight: 25 }
];

export interface Deploy {
  version: string;
  ts: number;
  author: string;
  summary: string;
  diff: string;
  rolled_back?: boolean;
}

export type Dimension = 'city' | 'browser' | 'route';

/** A visit fails when every dimension listed in `match` equals the visit's value. */
export interface Fault {
  /** The deploy that caused it, or null when the cause is outside our deploys. */
  version: string | null;
  match: Partial<Record<Dimension, string>>;
  error: string;
  /** What the (simulated) on-call engineer does when paged about a non-deploy fault. */
  mitigation?: string;
}

type DeployTemplate = Pick<Deploy, 'author' | 'summary' | 'diff'>;

export interface Scenario {
  /** The bad deploy, or null for an outage no deploy caused. */
  deploy: DeployTemplate | null;
  /** A specific harmless deploy to ship alongside; defaults to a random decoy. */
  decoy?: DeployTemplate;
  match: Fault['match'];
  error: string;
  mitigation?: string;
}

export const BASELINE_DEPLOYS: Array<DeployTemplate & { minutesAgo: number }> = [
  {
    minutesAgo: 190,
    author: 'maria',
    summary: 'Home: lazy-load hero carousel images',
    diff: `--- a/web/home/Hero.tsx
+++ b/web/home/Hero.tsx
-      <img src={slide.image} />
+      <img src={slide.image} loading="lazy" />`
  },
  {
    minutesAgo: 55,
    author: 'dev-bot',
    summary: 'Bump eslint from 9.14 to 9.15 (dev dependency)',
    diff: `--- a/package.json
+++ b/package.json
-    "eslint": "^9.14.0",
+    "eslint": "^9.15.0",`
  }
];

export const DECOYS: DeployTemplate[] = [
  {
    author: 'sam',
    summary: 'Footer: update copyright year',
    diff: `--- a/web/layout/Footer.tsx
+++ b/web/layout/Footer.tsx
-  <small>&copy; 2025 Example Store</small>
+  <small>&copy; 2026 Example Store</small>`
  },
  {
    author: 'lin',
    summary: 'Home: change promo banner copy',
    diff: `--- a/web/home/PromoBanner.tsx
+++ b/web/home/PromoBanner.tsx
-  <h2>Autumn sale: up to 20% off</h2>
+  <h2>Autumn sale: up to 30% off</h2>`
  }
];

export const SCENARIOS: Scenario[] = [
  {
    deploy: {
      author: 'priya',
      summary: 'Payments: move ca-east checkout traffic to new gateway pool',
      diff: `--- a/config/payment-routing.json
+++ b/config/payment-routing.json
 {
   "pools": ["pay-gw-pool-a", "pay-gw-pool-b"],
   "regions": {
-    "ca-east": "pay-gw-pool-a",
+    "ca-east": "pay-gw-pool-c",
     "us-east": "pay-gw-pool-a",
     "eu-west": "pay-gw-pool-b"
   }
 }`
    },
    match: { city: 'Toronto', route: '/checkout' },
    error: '502 Bad Gateway (upstream: payment-gateway)'
  },
  {
    deploy: {
      author: 'alex',
      summary: 'Auth: harden session cookie (SameSite=Strict, Partitioned)',
      diff: `--- a/services/auth/session.ts
+++ b/services/auth/session.ts
   // Set after the identity provider redirects back to /login/callback
   res.cookie('session', token, {
     httpOnly: true,
     secure: true,
-    sameSite: 'lax'
+    sameSite: 'strict',
+    partitioned: true // WebKit drops partitioned cookies set during a cross-site redirect
   });
   return res.redirect('/login');`
    },
    match: { browser: 'Safari', route: '/login' },
    error: 'ERR_TOO_MANY_REDIRECTS'
  },
  {
    deploy: {
      author: 'jordan',
      summary: 'Search: point queries at rebuilt products index',
      diff: `--- a/services/search/client.ts
+++ b/services/search/client.ts
   // products_v8 reindex job: SCHEDULED (not yet run)
   export const searchClient = createClient({
-    index: 'products_v7',
+    index: 'products_v8',
     timeoutMs: 800
   });`
    },
    match: { route: '/search' },
    error: '500 index_not_found_exception'
  },
  // Ambiguous: two checkout deploys, a generic error, and neither diff shows the bug.
  {
    deploy: {
      author: 'noor',
      summary: 'Checkout: upgrade tax-service client to v3',
      diff: `--- a/services/checkout/tax.ts
+++ b/services/checkout/tax.ts
-import { calculateTax } from '@acme/tax-client-v2';
+import { calculateTax } from '@acme/tax-client-v3';
 export async function taxFor(cart: Cart) {
   return calculateTax(cart);
 }`
    },
    decoy: {
      author: 'theo',
      summary: 'Checkout: enable redesigned order summary',
      diff: `--- a/services/checkout/summary.ts
+++ b/services/checkout/summary.ts
-const USE_NEW_SUMMARY = false;
+const USE_NEW_SUMMARY = true;
 export function renderSummary(order: Order) {
   return USE_NEW_SUMMARY ? renderSummaryV2(order) : renderSummaryV1(order);
 }`
    },
    match: { route: '/checkout' },
    error: '500 Internal Server Error'
  },
  // Not a deploy at all: both shipped deploys are harmless.
  {
    deploy: null,
    match: { city: 'Sydney' },
    error: '523 Origin Unreachable (edge PoP: SYD)',
    mitigation: 'Confirmed an outage at the Sydney PoP of our edge provider. Failed Sydney traffic over to Singapore.'
  }
];

export function pick<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}
