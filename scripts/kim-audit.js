"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DATA_ROOT =
  "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";

const DICT_URL = `${DATA_ROOT}/dicts/en.json`;
const KIM_DIR = path.join(process.cwd(), "kim");
const INDEX_FILE = path.join(process.cwd(), "archives", "kim.html");
const RENDERER_FILE = path.join(process.cwd(), "kim.js");

const KNOWN_TYPES = new Set([
  "StartDialogueNode",
  "EndDialogueNode",
  "DialogueNode",
  "PlayerChoiceDialogueNode",
  "ChemistryDialogueNode",
  "CheckBooleanDialogueNode",
  "CheckBooleanScriptDialogueNode",
  "CheckMultiBooleanDialogueNode",
  "CheckCounterDialogueNode",
  "SetBooleanDialogueNode",
  "ResetBooleanDialogueNode",
  "SpecialCompletionDialogueNode",
  "IncCounterDialogueNode",
  "ScriptDialogueNode"
]);

const RENDERER_HANDLERS = {
  StartDialogueNode: "START",
  EndDialogueNode: "END",
  DialogueNode: "DIALOGUE",
  PlayerChoiceDialogueNode: "PLAYER",
  ChemistryDialogueNode: "CHEMISTRY",
  CheckBooleanDialogueNode: "CHECK_BOOLEAN",
  CheckBooleanScriptDialogueNode: "CHECK_SCRIPT",
  CheckMultiBooleanDialogueNode: "CHECK_MULTI",
  CheckCounterDialogueNode: "CHECK_COUNTER",
  SetBooleanDialogueNode: "SET_BOOLEAN",
  ResetBooleanDialogueNode: "RESET_BOOLEAN",
  SpecialCompletionDialogueNode: "SPECIAL",
  IncCounterDialogueNode: "INC_COUNTER",
  ScriptDialogueNode: "SCRIPT"
};

const DATING_TERMS =
  /\b(dating|date|romance|romantic|relationship|breakup|break up|kiss|kissing|love|lover|partner|girlfriend|boyfriend|chemistry|confession|exclusive|together|feelings)\b/i;

function shortType(node) {
  return String(node?.type || "").split("/").pop();
}

function nodeId(id) {
  return String(id);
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
    const html = fs.readFileSync(
      path.join(KIM_DIR, file),
      "utf8"
    );

    const dataFile = html.match(
      /data-kim-file=["']([^"']+)["']/
    );

    const dataName = html.match(
      /data-kim-name=["']([^"']+)["']/
    );

    const rendererScripts = [
      ...html.matchAll(
        /<script\b[^>]*\bsrc=["']\.\.\/kim\.js["'][^>]*>/gi
      )
    ];

    if (!dataFile || !dataName) {
      throw new Error(
        `${file} is missing its KIM character settings.`
      );
    }

    if (rendererScripts.length !== 1) {
      throw new Error(
        `${file} must load ../kim.js exactly once; found ${rendererScripts.length}.`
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

function getEdges(node) {
  const edges = [];

  function add(ids, kind, label) {
    if (!Array.isArray(ids)) return;

    for (const id of ids) {
      edges.push({
        id,
        kind,
        label: label || kind
      });
    }
  }

  // Ordinary connections.
  add(node.Outgoing, "outgoing");

  // Expression-based paths.
  if (Array.isArray(node.Outputs)) {
    node.Outputs.forEach((output, index) => {
      add(
        output?.Outgoing,
        "output",
        output?.Expression || `Output ${index + 1}`
      );
    });
  }

  // Game-controlled condition paths.
  add(node.TrueNodes, "true");
  add(node.FalseNodes, "false");

  return edges;
}

function getSourceText(node, dictionary) {
  const keys = [node?.LocTag, node?.Content];

  for (const key of keys) {
    if (
      key &&
      Object.prototype.hasOwnProperty.call(dictionary, key)
    ) {
      return String(dictionary[key] || "");
    }
  }

  return keys
    .filter(Boolean)
    .join(" ");
}

function auditRenderer() {
  if (!fs.existsSync(RENDERER_FILE)) {
    throw new Error("kim.js could not be found.");
  }

  const code = fs.readFileSync(RENDERER_FILE, "utf8");
  const failures = [];

  console.log("\n========== RENDERER AUDIT ==========");

  for (const [type, handler] of Object.entries(RENDERER_HANDLERS)) {
    const pattern = new RegExp(
      `${handler}:\\s*["']${type}["']`
    );

    if (pattern.test(code)) {
      console.log(`PASS: ${type} has a ${handler} type definition.`);
    } else {
      console.error(`FAIL: ${type} has no ${handler} type definition.`);
      failures.push(type);
    }
  }

  const checks = [
    ["Conversation traversal", /function follow\s*\(ids\)/],
    ["Player choice interaction", /function showChoice\s*\(/],
    ["Choice clearing", /function clearChoices\s*\(/],
    ["Branch discovery", /function getNodeBranches\s*\(/],
    ["Ordinary outgoing connections", /function getOutgoing\s*\(/],
    ["Dialogue rendering", /function buildConversation\s*\(/],
    ["Source data loading", /async function loadCharacterPage\s*\(/],
    ["Dictionary loading", /Promise\.all\s*\(/],
    ["Traversal step limit", /MAX_STEPS/]
  ];

  for (const [label, pattern] of checks) {
    if (pattern.test(code)) {
      console.log(`PASS: ${label}.`);
    } else {
      console.error(`FAIL: ${label}.`);
      failures.push(label);
    }
  }

  console.log("====================================");

  return failures;
}

function auditDialogue(nodes, dictionary) {
  const byId = new Map();
  const duplicateIds = [];
  const brokenReferences = [];
  const missingTranslations = [];
  const missingLocTags = [];
  const unknownTypes = [];
  const datingNodes = [];
  const deadEnds = [];
  const typeCounts = new Map();

  let playerChoices = 0;
  let choicesWithoutContinuation = 0;
  let conditionNodes = 0;
  let conditionsWithoutBranches = 0;
  let trueBranches = 0;
  let falseBranches = 0;
  let outputBranches = 0;
  let ordinaryBranches = 0;
  let dialogueNodes = 0;
  let translatedDialogueNodes = 0;

  for (const node of nodes) {
    if (
      !node ||
      node.Id === undefined ||
      node.Id === null
    ) {
      throw new Error("A source node has no valid ID.");
    }

    const id = nodeId(node.Id);

    if (byId.has(id)) {
      duplicateIds.push(id);
    } else {
      byId.set(id, node);
    }

    const type = shortType(node);

    typeCounts.set(
      type || "(missing type)",
      (typeCounts.get(type || "(missing type)") || 0) + 1
    );

    if (!KNOWN_TYPES.has(type)) {
      unknownTypes.push({
        id,
        type: type || "(missing type)"
      });
    }

    if (
      type === "DialogueNode" ||
      type === "PlayerChoiceDialogueNode"
    ) {
      dialogueNodes++;

      const key = node.LocTag || node.Content;

      if (node.LocTag) {
        if (
          Object.prototype.hasOwnProperty.call(dictionary, node.LocTag) &&
          String(dictionary[node.LocTag] || "").trim()
        ) {
          translatedDialogueNodes++;
        } else if (
          String(node.LocTag).startsWith("/Lotus/Language/")
        ) {
          missingTranslations.push({
            id,
            key: node.LocTag
          });
        }
      } else {
        missingLocTags.push({
          id,
          content: node.Content || ""
        });

        if (
          key &&
          String(key).startsWith("/Lotus/Language/") &&
          !Object.prototype.hasOwnProperty.call(dictionary, key)
        ) {
          missingTranslations.push({
            id,
            key
          });
        }
      }
    }

    if (type === "PlayerChoiceDialogueNode") {
      playerChoices++;

      if (!Array.isArray(node.Outgoing) || !node.Outgoing.length) {
        choicesWithoutContinuation++;
      }
    }

    if (type.startsWith("Check")) {
      conditionNodes++;

      const hasTrue = Array.isArray(node.TrueNodes) &&
        node.TrueNodes.length > 0;

      const hasFalse = Array.isArray(node.FalseNodes) &&
        node.FalseNodes.length > 0;

      const hasOutputs = Array.isArray(node.Outputs) &&
        node.Outputs.some(output =>
          Array.isArray(output?.Outgoing) &&
          output.Outgoing.length > 0
        );

      if (!hasTrue && !hasFalse && !hasOutputs) {
        conditionsWithoutBranches++;
      }
    }

    const edges = getEdges(node);

    for (const edge of edges) {
      if (edge.kind === "true") trueBranches++;
      if (edge.kind === "false") falseBranches++;
      if (edge.kind === "output") outputBranches++;
      if (edge.kind === "outgoing") ordinaryBranches++;

      if (!byId.has(nodeId(edge.id))) {
        // Checked again after the full node index is built below.
      }
    }

    const searchable = [
      node.Content,
      node.LocTag,
      node.Script?.Function,
      node.Script?.Script,
      node.CounterName,
      JSON.stringify(node.OtherDialogueInfos || [])
    ].filter(Boolean).join(" ");

    if (DATING_TERMS.test(searchable)) {
      datingNodes.push({
        id,
        type,
        text: searchable.slice(0, 180)
      });
    }

    if (
      type !== "EndDialogueNode" &&
      edges.length === 0
    ) {
      deadEnds.push({
        id,
        type
      });
    }
  }

  const starts = nodes.filter(
    node => shortType(node) === "StartDialogueNode"
  );

  if (!starts.length) {
    throw new Error("No conversation starting points found.");
  }

  // Validate every edge after the complete ID index exists.
  for (const node of nodes) {
    for (const edge of getEdges(node)) {
      if (!byId.has(nodeId(edge.id))) {
        brokenReferences.push({
          from: nodeId(node.Id),
          to: nodeId(edge.id),
          kind: edge.kind
        });
      }
    }
  }

  // Walk all paths from every conversation start.
  // Conditional branches are both followed for source coverage.
  const reachable = new Set();
  const queue = starts.map(start => nodeId(start.Id));
  let position = 0;

  while (position < queue.length) {
    const id = queue[position++];

    if (reachable.has(id)) continue;

    const node = byId.get(id);
    if (!node) continue;

    reachable.add(id);

    for (const edge of getEdges(node)) {
      const target = nodeId(edge.id);

      if (byId.has(target) && !reachable.has(target)) {
        queue.push(target);
      }
    }
  }

  const unreachable = nodes
    .filter(node => !reachable.has(nodeId(node.Id)))
    .map(node => ({
      id: nodeId(node.Id),
      type: shortType(node)
    }));

  const reachableTypes = new Map();

  for (const id of reachable) {
    const type = shortType(byId.get(id));

    reachableTypes.set(
      type,
      (reachableTypes.get(type) || 0) + 1
    );
  }

  return {
    total: nodes.length,
    starts: starts.length,
    reachable: reachable.size,
    unreachable,
    duplicateIds,
    brokenReferences,
    missingTranslations,
    missingLocTags,
    unknownTypes,
    datingNodes,
    deadEnds,
    typeCounts,
    reachableTypes,
    playerChoices,
    choicesWithoutContinuation,
    conditionNodes,
    conditionsWithoutBranches,
    trueBranches,
    falseBranches,
    outputBranches,
    ordinaryBranches,
    dialogueNodes,
    translatedDialogueNodes
  };
}

function printCharacterReport(character, result) {
  console.log(`\n---------- ${character} ----------`);

  console.log(`Source nodes: ${result.total}`);
  console.log(`Conversation starts: ${result.starts}`);
  console.log(`Reachable nodes: ${result.reachable}`);
  console.log(`Unreachable nodes: ${result.unreachable.length}`);

  console.log("\nNode type inventory:");

  for (const [type, count] of [...result.typeCounts.entries()].sort()) {
    console.log(`  ${type}: ${count}`);
  }

  console.log("\nDialogue coverage:");

  console.log(`  Dialogue and player-response nodes: ${result.dialogueNodes}`);
  console.log(`  Player-choice nodes: ${result.playerChoices}`);
  console.log(`  Translated dialogue nodes: ${result.translatedDialogueNodes}`);
  console.log(`  Choices without continuation: ${result.choicesWithoutContinuation}`);

  console.log("\nGame condition coverage:");

  console.log(`  Condition nodes: ${result.conditionNodes}`);
  console.log(`  Conditions without branches: ${result.conditionsWithoutBranches}`);
  console.log(`  True branch connections: ${result.trueBranches}`);
  console.log(`  False branch connections: ${result.falseBranches}`);
  console.log(`  Expression output connections: ${result.outputBranches}`);
  console.log(`  Ordinary outgoing connections: ${result.ordinaryBranches}`);

  console.log("\nDating and relationship-related source matches:");

  console.log(`  Matching nodes: ${result.datingNodes.length}`);

  for (const node of result.datingNodes) {
    console.log(`  ${node.id} [${node.type}]: ${node.text}`);
  }

  if (result.unreachable.length) {
    console.warn("\nUnreachable source nodes:");

    for (const node of result.unreachable) {
      console.warn(`  ${node.id} [${node.type}]`);
    }
  }

  if (result.deadEnds.length) {
    console.warn("\nNon-ending nodes without outgoing connections:");

    for (const node of result.deadEnds) {
      console.warn(`  ${node.id} [${node.type}]`);
    }
  }

  if (result.missingTranslations.length) {
    console.warn("\nMissing English translations:");

    for (const item of result.missingTranslations) {
      console.warn(`  Node ${item.id}: ${item.key}`);
    }
  }

  if (result.missingLocTags.length) {
    console.warn(
      `\nNodes without LocTag: ${result.missingLocTags.length}`
    );
  }

  if (result.unknownTypes.length) {
    console.error("\nUnknown source node types:");

    for (const item of result.unknownTypes) {
      console.error(`  Node ${item.id}: ${item.type}`);
    }
  }

  if (result.choicesWithoutContinuation) {
    console.error(
      "\nPlayer-choice nodes without a continuation:",
      result.choicesWithoutContinuation
    );
  }

  if (result.conditionsWithoutBranches) {
    console.error(
      "\nCondition nodes without branches:",
      result.conditionsWithoutBranches
    );
  }

  if (result.brokenReferences.length) {
    console.error("\nBroken source references:");

    for (const item of result.brokenReferences) {
      console.error(
        `  ${item.from} -> ${item.to} (${item.kind})`
      );
    }
  }

  if (result.duplicateIds.length) {
    console.error("\nDuplicate source IDs:");

    for (const id of result.duplicateIds) {
      console.error(`  ${id}`);
    }
  }
}

async function main() {
  console.log("THE LORAK CODEX — EXPANDED KIM DIALOGUE AUDIT\n");

  const pages = discoverPages();

  console.log(`Published KIM pages found: ${pages.length}`);

  for (const page of pages) {
    console.log(`  ${page.character}: ${page.page}`);
  }

  const rendererFailures = auditRenderer();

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

  let failedPages = 0;
  let totalNodes = 0;
  let totalStarts = 0;
  let totalReachable = 0;
  let totalUnreachable = 0;
  let totalChoices = 0;
  let totalConditions = 0;
  let totalDatingMatches = 0;
  let totalBroken = 0;
  let totalDuplicates = 0;
  let totalUnknownTypes = 0;
  let totalMissingTranslations = 0;
  let totalChoiceErrors = 0;
  let totalConditionErrors = 0;

  const checkedSources = new Set();

  for (const page of pages) {
    console.log(`\nChecking ${page.character}...`);

    if (checkedSources.has(page.source)) {
      console.error(
        `FAIL: Duplicate source assignment: ${page.source}`
      );
      failedPages++;
      continue;
    }

    checkedSources.add(page.source);

    try {
      const filename =
        `${page.source}Dialogue_rom.dialogue.json`;

      const nodes = await fetchJson(
        `${DATA_ROOT}/data/${filename}`,
        `${page.character} dialogue`
      );

      if (!Array.isArray(nodes)) {
        throw new Error("Dialogue source is not an array.");
      }

      const result = auditDialogue(nodes, dictionary);

      printCharacterReport(page.character, result);

      totalNodes += result.total;
      totalStarts += result.starts;
      totalReachable += result.reachable;
      totalUnreachable += result.unreachable.length;
      totalChoices += result.playerChoices;
      totalConditions += result.conditionNodes;
      totalDatingMatches += result.datingNodes.length;
      totalBroken += result.brokenReferences.length;
      totalDuplicates += result.duplicateIds.length;
      totalUnknownTypes += result.unknownTypes.length;
      totalMissingTranslations += result.missingTranslations.length;
      totalChoiceErrors += result.choicesWithoutContinuation;
      totalConditionErrors += result.conditionsWithoutBranches;

    } catch (error) {
      failedPages++;
      console.error(`FAILED ${page.character}: ${error.message}`);
    }
  }

  if (fs.existsSync(INDEX_FILE)) {
    const indexHtml = fs.readFileSync(INDEX_FILE, "utf8");

    for (const page of pages) {
      const link = `../kim/${page.page}`;

      if (!indexHtml.includes(link)) {
        console.warn(
          `INDEX WARNING: ${page.page} is not linked from archives/kim.html.`
        );
      }
    }
  } else {
    console.warn("INDEX WARNING: archives/kim.html was not found.");
  }

  console.log("\n========== FINAL AUDIT SUMMARY ==========");

  console.log(`Published character pages: ${pages.length}`);
  console.log(`Failed pages: ${failedPages}`);
  console.log(`Renderer checks failed: ${rendererFailures.length}`);

  console.log(`Total source nodes: ${totalNodes}`);
  console.log(`Total conversation starts: ${totalStarts}`);
  console.log(`Reachable source nodes: ${totalReachable}`);
  console.log(`Unreachable source nodes: ${totalUnreachable}`);

  console.log(`Player-choice nodes: ${totalChoices}`);
  console.log(`Game condition nodes: ${totalConditions}`);
  console.log(`Dating-related source matches: ${totalDatingMatches}`);

  console.log(`Broken references: ${totalBroken}`);
  console.log(`Duplicate IDs: ${totalDuplicates}`);
  console.log(`Unknown node types: ${totalUnknownTypes}`);
  console.log(`Missing English translations: ${totalMissingTranslations}`);
  console.log(`Player choices without continuation: ${totalChoiceErrors}`);
  console.log(`Conditions without branches: ${totalConditionErrors}`);

  console.log("==========================================");

  const failed =
    failedPages ||
    rendererFailures.length ||
    totalBroken ||
    totalDuplicates ||
    totalUnknownTypes ||
    totalChoiceErrors ||
    totalConditionErrors;

  if (failed) {
    console.error("\nKIM SOURCE AUDIT FAILED.");
    process.exitCode = 1;
  } else {
    console.log("\nKIM SOURCE AUDIT PASSED.");
  }

  console.log(
    "\nIMPORTANT: This audit follows every source connection, including both outcomes of game-controlled conditions. It checks source coverage, not the actual in-game state of a player's save."
  );

  console.log(
    "Dating-related matches are keyword-based leads for review. They are not proof that every romance scene or progression condition has been displayed correctly."
  );

  console.log(
    "A successful source audit does not replace a browser test that verifies the actual dialogue shown when visitors select player responses."
  );
}

main().catch(error => {
  console.error("\nKIM audit could not run:", error);
  process.exitCode = 1;
});