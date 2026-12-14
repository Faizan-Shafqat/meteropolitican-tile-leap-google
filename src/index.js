import { config } from "./config.js";
import { log } from "./utils/logger.js";
import app from "./app.js";
import { startBackfillScheduler } from "./services/backfill.js";

app.listen(config.port, () => {
  log(`Example app listening on port ${config.port}`);
  startBackfillScheduler();
});
