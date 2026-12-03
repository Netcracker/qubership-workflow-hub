import fs from "node:fs";
import { load as loadYaml } from "js-yaml";
import * as core from "@actions/core";
import path from "node:path";
import log from "@qubership/action-logger";
import Ajv from "ajv";
import schema from "../config.schema.json" with { type: "json" };

// Cache schema and validator for performance
let cachedAjv = null;
let cachedValidator = null;

function getAjv() {
  if (!cachedAjv) {
    cachedAjv = new Ajv();
  }
  return cachedAjv;
}

function getValidator() {
  if (!cachedValidator) {
    cachedValidator = getAjv().compile(schema);
  }
  return cachedValidator;
}

class ConfigLoader {
  load(filePath, debug = false) {
    const configPath = path.resolve(filePath);
    log.dim(`Try to reading configuration ${configPath}`);

    if (!fs.existsSync(configPath)) {
      log.notice(`Configuration file not found: ${configPath}`);
      return null;
    }

    const fileContent = fs.readFileSync(configPath, 'utf8');

    let config;
    try {
      config = loadYaml(fileContent);
      if (debug) {
        log.dim("🔍 Loaded configuration YAML:", JSON.stringify(config, null, 2));
        log.dim("🔑 Object Keys:", Object.keys(config));
      }
    } catch (error) {
      throw new Error(`Error parsing YAML configuration file ${configPath}: ${error.message}`);
    }

    if (config?.rules !== undefined && (config["branches-template"] !== undefined || config["distribution-tag"] !== undefined)) {
      throw new Error(
        `Configuration file ${configPath} is invalid: 'rules' cannot be combined with 'branches-template' or 'distribution-tag'`,
      );
    }

    const validate = getValidator();
    const valid = validate(config);
    if (!valid) {
      const errors = getAjv().errorsText(validate.errors);
      throw new Error(`Configuration file ${configPath} is invalid: ${errors}`);
    }

    core.info(`💡 Configuration file is valid: ${valid}`);
    return config;
  }
}

export default ConfigLoader;
