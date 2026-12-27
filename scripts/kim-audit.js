
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DATA_ROOT =
  "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";

const DICT_URL = `${DATA_ROOT}/dicts/en.json`;
const KIM_DIR = path.join(process.cwd(), "kim");
const INDEX_FILE = path.join(process.cwd(), "archives", "kim.html");

const HANDLED_TYPES = new Set([
  "StartDialogueNode",
  "EndDialogueNode",
  "DialogueNode",
  "PlayerChoiceDialogueNode",
  "ChemistryDialogueNode",
  "ScriptDialogueNode",
  "SetBooleanDialogueNode",
  "ResetBooleanDialogueNode",
  "SpecialCompletionDialogueNode"
]);

function shortType(node) {
  return String(node.type || "").split("/").pop();
}

function getBranches(node) {
  if (Array.isArray(node.Outputs) && node.Outputs.length) {
    return node.Outputs.flatMap((out, index) =>
      (out.Outgoing || []).map(id => ({
        id,
        label: out.Expression || `Path ${index + 1}`
      }))
    );
  }

  if (
    Array.isArray(node.TrueNodes) ||
    Array.isArray(node.FalseNodes)
  ) {
    return [
      ...(node.TrueNodes || []).map(id => ({ id })),
      ...(node.FalseNodes || []).map(id => ({ id }))
    ];
  }

  return (node.Outgoing || []).map(id => ({ id }));
}

async function fetchJson(url, label) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`${label}: HTTP ${response.status}`);
  }

  return response.json();
}

function discoverPages() {
  if (!fs.existsSync(KIM_DIR)) {
    throw new Error("The kim folder does not exist.");
  }

  const files = fs.readdirSync(KIM_DIR)
    .filter(file => file.endsWith(".html"))
    .sort();

  const pages = [];

  for (const file of files) {
    const pagePath = path.join(KIM_DIR, file);
    const html = fs.readFileSync(pagePath, "utf8");

    const dataFile = html.match(
      /data-kim-file=["']([^"']+)["']/
    );

    const dataName = html.match(
      /data-kim-name=["']([^"']+)["']/
    );

    const loadsScript = /<script[^>]+src=["']\.\.\/kim\.js["']/i
      .test(html);

    if (!dataFile || !dataName) {
      throw new Error(
        `${file} is missing its KIM character settings.`
      );
    }

    if (!loadsScript) {
      throw new Error(
        `${file} does not load ../kim.js.`
      );
    }

    pages.push({
      page: file,
      character: dataName[1],
      source: dataFile[1]
    });
  }

  if (!pages.length) {
    throw new Error("No published KIM character pages found.");
  }

  return pages;
}

function auditDialogue(nodes, dictionary) {
  const byId = new Map();
  const duplicateIds = [];
  const brokenReferences = [];
  const missingTranslations = [];
  const unknownTypes = [];

  for (const node of nodes) {
    if (!node || node.Id === undefined || node.Id === null) {
      throw new Error("A dialogue node has no valid ID.");
    }

    if (byId.has(node.Id)) {
      duplicateIds.push(node.Id);
    } else {
      byId.set(node.Id, node);
    }
  }

  const starts = nodes.filter(
    node => shortType(node) === "StartDialogueNode"
  );

  if (!starts.length) {
    throw new Error("No conversation starting points found.");
  }

  for (const node of nodes) {
    const type = shortType(node);

    if (
      !HANDLED_TYPES.has(type) &&
      !type.startsWith("Check")
    ) {
      unknownTypes.push({ id: node.Id, type });
    }

    if (
      type === "DialogueNode" ||
      type === "PlayerChoiceDialogueNode"
    ) {
      const key = node.LocTag || node.Content;

      if (
        key &&
        String(key).startsWith("/Lotus/Language/") &&
        !Object.prototype.hasOwnProperty.call(dictionary, key)
      ) {
        missingTranslations.push({
          id: node.Id,
          key
        });
      }
    }

    for (const branch of getBranches(node)) {
      if (!byId.has(branch.id)) {
        brokenReferences.push({
          from: node.Id,
          to: branch.id
        });
      }
    }
  }

  const reachable = new Set();
  const queue = starts.map(start => start.Id);

  while (queue.length) {
    const id = queue.shift();

    if (reachable.has(id)) continue;

    const node = byId.get(id);
    if (!node) continue;

    reachable.add(id);

    for (const branch of getBranches(node)) {
      if (byId.has(branch.id) && !reachable.has(branch.id)) {
        queue.push(branch.id);
      }
    }
  }

  return {
    total: nodes.length,
    starts: starts.length,
    reachable: reachable.size,
    unlinked: nodes.length - reachable.size,
    brokenReferences,
    duplicateIds,
    missingTranslations,
    unknownTypes
  };
}

async function main() {
  console.log("THE LORAK CODEX — KIM COMPLETENESS AUDIT\n");

  const pages = discoverPages();

  console.log(`Published KIM pages found: ${pages.length}`);

  for (const page of pages) {
    console.log(`  ${page.character}: ${page.page}`);
  }

  const dictionary = await fetchJson(
    DICT_URL,
    "English dictionary"
  );

  if (
    !dictionary ||
    typeof dictionary !== "object" ||
    Array.isArray(dictionary)
  ) {
    throw new Error("English dictionary has an invalid format.");
  }

  let failed = 0;
  let totalNodes = 0;
  let totalStarts = 0;
  let totalReachable = 0;
  let totalUnlinked = 0;
  let totalBroken = 0;
  let totalDuplicates = 0;
  let totalTranslations = 0;
  let totalUnknown = 0;

  const checkedSources = new Set();

  for (const page of pages) {
    console.log(`\nChecking ${page.character}...`);

    if (checkedSources.has(page.source)) {
      console.error(
        `Duplicate source assignment: ${page.source}`
      );
      failed++;
      continue;
    }

    checkedSources.add(page.source);

    try {
      const filename =
        `${page.source}Dialogue_rom.dialogue.json`;

      const url = `${DATA_ROOT}/data/${filename}`;

      const nodes = await fetchJson(
        url,
        `${page.character} dialogue`
      );

      if (!Array.isArray(nodes)) {
        throw new Error("Dialogue source is not an array.");
      }

      const result = auditDialogue(nodes, dictionary);

      totalNodes += result.total;
      totalStarts += result.starts;
      totalReachable += result.reachable;
      totalUnlinked += result.unlinked;
      totalBroken += result.brokenReferences.length;
      totalDuplicates += result.duplicateIds.length;
      totalTranslations += result.missingTranslations.length;
      totalUnknown += result.unknownTypes.length;

      console.log(`  Source nodes: ${result.total}`);
      console.log(`  Conversations: ${result.starts}`);
      console.log(`  Reachable nodes: ${result.reachable}`);

      if (result.unlinked) {
        console.warn(
          `  WARNING: ${result.unlinked} nodes are not reachable from a conversation start.`
        );
      }

      if (result.missingTranslations.length) {
        console.warn(
          `  Missing translations: ${result.missingTranslations.length}`
        );
      }

      if (result.unknownTypes.length) {
        console.warn(
          `  Unknown node types: ${result.unknownTypes.length}`
        );
      }

      if (result.brokenReferences.length) {
        console.error(
          "  Broken references:",
          result.brokenReferences
        );
      }

      if (result.duplicateIds.length) {
        console.error(
          "  Duplicate node IDs:",
          result.duplicateIds
        );
      }

    } catch (error) {
      failed++;
      console.error(`  FAILED: ${error.message}`);
    }
  }

  if (fs.existsSync(INDEX_FILE)) {
    const indexHtml = fs.readFileSync(INDEX_FILE, "utf8");

    for (const page of pages) {
      const link = `../kim/${page.page}`;

      if (!indexHtml.includes(link)) {
        console.warn(
          `INDEX WARNING: ${page.page} is not linked from the KIM archive index.`
        );
      }
    }
  }

  console.log("\n========== AUDIT SUMMARY ==========");
  console.log(`Published character pages: ${pages.length}`);
  console.log(`Failed pages: ${failed}`);
  console.log(`Source nodes: ${totalNodes}`);
  console.log(`Conversation starts: ${totalStarts}`);
  console.log(`Reachable nodes: ${totalReachable}`);
  console.log(`Unlinked nodes: ${totalUnlinked}`);
  console.log(`Broken references: ${totalBroken}`);
  console.log(`Duplicate IDs: ${totalDuplicates}`);
  console.log(`Missing translations: ${totalTranslations}`);
  console.log(`Unknown node types: ${totalUnknown}`);
  console.log("===================================");

  if (failed || totalBroken || totalDuplicates) {
    console.error("\nKIM AUDIT FAILED.");
    process.exitCode = 1;
  } else {
    console.log("\nKIM SOURCE AND PAGE CHECKS PASSED.");
  }

  console.log(
    "\nThis audit checks published page coverage against the available source graph. It cannot prove that the upstream data contains every line in the game."
  );
}

main().catch(error => {
  console.error("\nKIM audit could not run:", error);
  process.exitCode = 1;
});
