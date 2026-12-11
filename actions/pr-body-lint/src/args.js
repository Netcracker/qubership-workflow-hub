'use strict';

function camelCase(name) {
  return name.replace(/-([a-z0-9])/g, (_, char) => char.toUpperCase());
}

/**
 * Tiny argv parser: --key value, --key=value, --flag.
 * Unknown flags are simply collected; the CLI decides what it understands.
 */
function parseArgv(argv) {
  const options = { _: [] };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      options._.push(arg);
      continue;
    }

    const body = arg.slice(2);
    const equals = body.indexOf('=');
    if (equals !== -1) {
      options[camelCase(body.slice(0, equals))] = body.slice(equals + 1);
      continue;
    }

    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      options[camelCase(body)] = true;
    } else {
      options[camelCase(body)] = next;
      i += 1;
    }
  }

  return options;
}

module.exports = { parseArgv };
