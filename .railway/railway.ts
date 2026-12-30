import { defineRailway, github, postgres, preserve, project, service, volume } from "railway/iac";

const REGION = "asia-southeast1-eqsg3a";
// The custom domain must route to the port the server listens on.
const PORT = 8080;

export default defineRailway(() => {
  const db = postgres("Postgres", { region: REGION });
  db.deploy = { multiRegionConfig: { [REGION]: { numReplicas: 1 } } };
  db.networking = { privateNetworkEndpoint: "postgres" };
  // Declared exactly as it is on Railway, so a plan never moves or replaces the data.
  const data = volume("postgres-volume", {
    alerts: { usage: { "80": {}, "95": {}, "100": {} } },
    allowOnlineResize: true,
    region: REGION,
    sizeMB: 5000,
  });

  const app = service("vanshavali", {
    // Wait for CI: only commits that pass GitHub Actions deploy.
    source: github("aakarshsingh/vanshavali", { branch: "main", checkSuites: true }),
    // A failed migration stops the deploy and leaves the old version running.
    preDeploy: "npm run migrate",
    // Not "npm start": npm exits with an error on SIGTERM, so Railway reports
    // every replaced deployment as crashed.
    start: "node server.js",
    deploy: { drainingSeconds: 15 }, // server.js allows 10 seconds to shut down.
    healthcheck: "/health",
    replicas: { [REGION]: 1 },
    domains: [{ domain: "vanshavali.aakarsh.app", port: PORT }],
    env: {
      NODE_ENV: "production",
      PORT: String(PORT),
      DATABASE_URL: db.env.DATABASE_URL,
      // Secrets set in Railway: keep whatever value is there.
      SESSION_SECRET: preserve(),
      ANTHROPIC_API_KEY: preserve(),
    },
  });

  return project("vanshavali", {
    variables: { managed: true },
    resources: [app, db, data],
  });
});
