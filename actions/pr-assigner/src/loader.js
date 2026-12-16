import fs from "node:fs";
import { load as loadYaml } from "js-yaml";
import schema from "../config.schema.json" with { type: "json" };
import path from "node:path";
import log from '@qubership/action-logger';

import Ajv from "ajv";

class ConfigLoader {
  // With optional set, an unusable file only gives a warning instead of failing the step.
  load(filePath, { optional = false } = {}) {
    const reject = message => (optional ? log.warn(`${message} The file ${filePath} is ignored.`) : log.fail(message));
    const configPath = path.resolve(filePath);
    log.info(`💡 Reading configuration ${configPath}`);

    if (!fs.existsSync(configPath)) {
      log.error(`❗️ Configuration file not found: ${configPath}`);
      return;
    }

    let fileContent;
    try {
      fileContent = fs.readFileSync(configPath, 'utf8');
    }
    catch (error) {
      reject(`❗️ Error reading configuration file: ${error.message}.`);
      return;
    }

    let config;
    try {
      config = loadYaml(fileContent);
    }
    catch (error) {
      reject(`❗️ Error parsing YAML file: ${error.message}`);
      return;
    }

    const ajv = new Ajv();
    const validate = ajv.compile(schema);
    const valid = validate(config);
    if (!valid) {
      const errors = ajv.errorsText(validate.errors);
      reject(`❗️ Configuration validation error: ${errors}.`);
      return;
    }
    log.success(`✅ Configuration file is valid.`);
    return config;
  }
}

export default ConfigLoader;