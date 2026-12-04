// Preloaded into the backup CLI by tests/scripts/backup.test.ts. The Neon driver sends its queries to
// https://api.<host minus its first label>/sql and ignores the port; this sends them to the URL's own host and
// port over plain http, so a local server can stand in for the database without leaving the machine.
import { neonConfig } from "@neondatabase/serverless";

neonConfig.fetchEndpoint = (host, port) => `http://${host}:${port}/sql`;
