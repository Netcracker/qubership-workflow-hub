'use strict';

/**
 * Minimal, dependency-free markdown structure parser.
 *
 * It does not try to be a full CommonMark implementation. It only needs to
 * answer three questions reliably:
 *   1. Which sections does the body have (ATX headings, outside code fences)?
 *   2. What is inside each section (prose, checkboxes, media)?
 *   3. Which template anchors are present?
 */

const ATX_HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CHECKBOX_RE = /^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+\[([ xX])\][ \t]*(.*)$/;
const ANCHOR_RE = /<!--[ \t]*prlint:[ \t]*(?:id=)?([A-Za-z0-9._-]+)[ \t]*-->/i;
const IMAGE_RE = /!\[[^\]]*\]\([^)]*\)|<img\b/i;

function normalizeNewlines(text) {
  return String(text == null ? '' : text).replace(/\r\n?/g, '\n');
}

/**
 * Replace HTML comments with spaces while preserving newlines and offsets,
 * so that headings/checkboxes hidden inside comments are not parsed.
 */
function maskHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, ' '));
}

function stripHtmlComments(text) {
  return String(text == null ? '' : text).replace(/<!--[\s\S]*?-->/g, ' ');
}

function normalizeTitle(title) {
  return String(title == null ? '' : title)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[*_`~]/g, '')
    .replace(/[\s:?!.,;]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Remove fenced code blocks (keeping line count intact). */
function stripFencedBlocks(text) {
  const lines = normalizeNewlines(text).split('\n');
  const out = [];
  let fence = null;

  for (const line of lines) {
    const match = line.match(FENCE_RE);
    if (fence) {
      if (
        match &&
        match[1][0] === fence.char &&
        match[1].length >= fence.length &&
        match[2].trim() === ''
      ) {
        fence = null;
      }
      out.push('');
      continue;
    }
    if (match) {
      fence = { char: match[1][0], length: match[1].length };
      out.push('');
      continue;
    }
    out.push(line);
  }

  return out.join('\n');
}

/**
 * Reduce markdown to countable prose: no comments, code, URLs, images or
 * list markers. Keeps human-readable text in any language.
 */
function toProse(text) {
  let out = stripFencedBlocks(stripHtmlComments(text));

  out = out.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  out = out.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  out = out.replace(/<https?:\/\/[^>]+>/g, ' ');
  out = out.replace(/https?:\/\/\S+/g, ' ');
  out = out.replace(/`[^`]*`/g, ' ');
  out = out.replace(/<[^>]*>/g, ' ');
  out = out.replace(/^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+\[[ xX]\][ \t]*/gm, ' ');
  out = out.replace(/^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+/gm, ' ');
  out = out.replace(/^[ \t]*>[ \t]?/gm, ' ');
  out = out.replace(/[|#*_~>]/g, ' ');

  return out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function countWords(text) {
  const matches = String(text == null ? '' : text).match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu);
  return matches ? matches.length : 0;
}

function finalizeSection(section) {
  section.rawContent = section.lines.map((line) => line.text).join('\n');
  section.content = stripHtmlComments(section.rawContent);
  section.searchText = section.content;
  section.prose = toProse(section.rawContent);
  section.words = countWords(section.prose);
  section.chars = section.prose.length;
  section.hasMedia = IMAGE_RE.test(section.rawContent);

  const anchor = section.rawContent.match(ANCHOR_RE);
  section.anchor = anchor ? anchor[1].toLowerCase() : null;

  section.checkboxes = [];
  for (const line of section.lines) {
    if (line.inFence) continue;
    const match = line.masked.match(CHECKBOX_RE);
    if (!match) continue;
    section.checkboxes.push({
      checked: match[1].toLowerCase() === 'x',
      text: stripHtmlComments(match[2]).trim(),
      lineNo: line.lineNo,
    });
  }

  section.hasContent =
    section.prose !== '' || section.checkboxes.length > 0 || section.hasMedia;
  section.endLine = section.lines.length
    ? section.lines[section.lines.length - 1].lineNo
    : section.startLine;

  return section;
}

/**
 * @param {string} body raw pull request body
 * @returns {{body: string, sections: Array, preamble: string, prose: string, words: number, chars: number, headings: Array}}
 */
function parseMarkdown(body) {
  const original = normalizeNewlines(body);
  const masked = maskHtmlComments(original);
  const originalLines = original.split('\n');
  const maskedLines = masked.split('\n');

  const sections = [];
  const preamble = [];
  let current = null;
  let fence = null;

  for (let i = 0; i < maskedLines.length; i += 1) {
    const lineNo = i + 1;
    const maskedLine = maskedLines[i];
    const text = originalLines[i] == null ? '' : originalLines[i];

    if (fence) {
      const close = maskedLine.match(FENCE_RE);
      const target = current ? current.lines : preamble;
      target.push({ lineNo, text, masked: maskedLine, inFence: true });
      if (
        close &&
        close[1][0] === fence.char &&
        close[1].length >= fence.length &&
        close[2].trim() === ''
      ) {
        fence = null;
      }
      continue;
    }

    const opening = maskedLine.match(FENCE_RE);
    if (opening) {
      fence = { char: opening[1][0], length: opening[1].length };
      const target = current ? current.lines : preamble;
      target.push({ lineNo, text, masked: maskedLine, inFence: true });
      continue;
    }

    const heading = maskedLine.match(ATX_HEADING_RE);
    if (heading && heading[2].trim() !== '') {
      current = {
        index: sections.length,
        title: heading[2].trim(),
        normalizedTitle: normalizeTitle(heading[2]),
        level: heading[1].length,
        startLine: lineNo,
        endLine: lineNo,
        anchor: null,
        lines: [],
      };
      sections.push(current);
      continue;
    }

    const target = current ? current.lines : preamble;
    target.push({ lineNo, text, masked: maskedLine, inFence: false });
  }

  for (const section of sections) finalizeSection(section);

  const preambleText = preamble.map((line) => line.text).join('\n');
  const bodyText = [preambleText, ...sections.map((section) => section.rawContent)]
    .filter((chunk) => chunk !== '')
    .join('\n');
  const prose = toProse(bodyText);

  return {
    body: original,
    sections,
    preamble: preambleText,
    prose,
    words: countWords(prose),
    chars: prose.length,
    headings: sections.map((section) => ({
      title: section.title,
      normalizedTitle: section.normalizedTitle,
      level: section.level,
      lineNo: section.startLine,
      anchor: section.anchor,
    })),
  };
}

module.exports = {
  parseMarkdown,
  normalizeTitle,
  normalizeNewlines,
  maskHtmlComments,
  stripHtmlComments,
  stripFencedBlocks,
  toProse,
  countWords,
};
