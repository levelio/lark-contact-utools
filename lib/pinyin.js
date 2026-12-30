"use strict";

const { pinyin } = require("pinyin-pro");

const CACHE_LIMIT = 8000;
const nameFormsCache = new Map();

function isAsciiAlphaNum(code) {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function isCjkChar(ch) {
  const code = ch.codePointAt(0);
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

function nameForms(text) {
  if (!text) {
    return { initials: "", full: "", syllables: [] };
  }
  const hit = nameFormsCache.get(text);
  if (hit) {
    return hit;
  }

  let initials = "";
  let full = "";
  const syllables = [];
  let latinBuf = "";

  const flushLatin = () => {
    if (!latinBuf) return;
    const low = latinBuf.toLowerCase();
    initials += low[0];
    full += low;
    syllables.push(low);
    latinBuf = "";
  };

  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (isCjkChar(ch)) {
      flushLatin();
      const arr = pinyin(ch, { toneType: "none", type: "array", nonZh: "removed" });
      const plain = (arr && arr[0] ? arr[0] : "").toLowerCase().replace(/[^a-z]/g, "");
      if (plain) {
        initials += plain[0];
        full += plain;
        syllables.push(plain);
      }
    } else if (isAsciiAlphaNum(code)) {
      latinBuf += ch;
    } else {
      flushLatin();
    }
  }
  flushLatin();

  const forms = { initials, full, syllables };
  if (nameFormsCache.size >= CACHE_LIMIT) {
    nameFormsCache.clear();
  }
  nameFormsCache.set(text, forms);
  return forms;
}

function fuzzySyllableMatch(syllables, query) {
  const dfs = (idx, rem) => {
    if (!rem) return true;
    if (idx >= syllables.length) return false;
    if (dfs(idx + 1, rem)) return true;
    const syl = syllables[idx];
    const maxLen = Math.min(syl.length, rem.length);
    for (let take = maxLen; take >= 1; take -= 1) {
      if (syl.slice(0, take) === rem.slice(0, take) && dfs(idx + 1, rem.slice(take))) {
        return true;
      }
    }
    return false;
  };
  return dfs(0, query);
}

/**
 * Score a lowercase non-empty query against display name, optional English name,
 * email, and department. Higher is better; null means no match.
 */
function matchScore(queryLower, name, enName, email, department) {
  if (!queryLower) return 0;

  const safeName = typeof name === "string" ? name : "";
  const nameLower = safeName.toLowerCase();
  if (nameLower === queryLower) return 100;
  const pos = nameLower.indexOf(queryLower);
  if (pos !== -1) {
    return 96 - Math.min(pos, 35);
  }

  if (enName) {
    const low = enName.toLowerCase();
    if (low === queryLower) return 95;
    if (low.startsWith(queryLower)) return 92;
    if (low.includes(queryLower)) return 86;
  }

  if (email) {
    const low = email.toLowerCase();
    if (low.startsWith(queryLower)) return 88;
    if (low.includes(queryLower)) return 82;
  }

  const forms = nameForms(safeName);
  if (forms.initials === queryLower) return 85;
  if (forms.initials.startsWith(queryLower)) return 80;
  if (forms.initials.includes(queryLower)) return 65;
  if (forms.full === queryLower) return 78;
  if (forms.full.startsWith(queryLower)) return 70;
  if (forms.full.includes(queryLower)) return 55;
  if (forms.syllables.some((s) => s.startsWith(queryLower))) return 45;

  if (fuzzySyllableMatch(forms.syllables, queryLower)) return 35;

  if (department && department.toLowerCase().includes(queryLower)) {
    return 25;
  }

  return null;
}

module.exports = {
  nameForms,
  matchScore,
};
