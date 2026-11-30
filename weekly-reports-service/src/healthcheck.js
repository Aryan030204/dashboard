// Docker healthcheck of the conversion worker. Exit 0 = healthy. Note: compose only reports an unhealthy container,
// it does not restart it.
require("dotenv").config();

const { getConfig } = require("./config");
const { checkHealth, healthFilePath } = require("./services/health");

const result = checkHealth(healthFilePath(getConfig().uploadTmpDir));
if (!result.ok) console.log(result.reason);
process.exit(result.ok ? 0 : 1);
