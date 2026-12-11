'use strict';

/** Workflow command escaping, see GitHub Actions docs. */
function escapeWorkflowData(value) {
  return String(value == null ? '' : value)
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function escapeWorkflowProperty(value) {
  return escapeWorkflowData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

module.exports = { escapeWorkflowData, escapeWorkflowProperty };
