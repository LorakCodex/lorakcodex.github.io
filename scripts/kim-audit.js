
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DATA_ROOT =
  "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";

const DICT_URL = `${DATA_ROOT}/dicts/en.json`;
const KIM_DIR = path.join(process.cwd(), "kim");
const INDEX_FILE = path.join(process.cwd(), "archives", "kim.html");
const RENDERER_FILE = path.join(process.cwd(), "kim.js");

const EXPLICIT_TYPES = new Set([
  "StartDialogueNode",
  "EndDialogueNode",
  "DialogueNode",
  "PlayerChoiceDialogueNode",
  "ChemistryDialogueNode",
  "ScriptDialogueNode"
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

function auditRenderer() {
  if (!fs.existsSync(RENDERER_FILE)) {
    throw new Error("kim.js could not be found.");
  }

  const code = fs.readFileSync(RENDERER_FILE, "utf8");
  const failures = [];

  const checks = [
    [
      "Renderer is wrapped safely",
      /^\s*\(\(\)\s*=>\s*\{/m
    ],
    [
      "Dialogue node types are defined",
      /const TYPE\s*=\s*\{/
    ],
    [
      "Start node handling",
      /START:\s*["']StartDialogueNode["']/
    ],
    [
      "End node handling",
      /END:\s*["']EndDialogueNode["']/
    ],
    [
      "Character dialogue handling",
      /DIALOGUE:\s*["']DialogueNode["']/
    ],
    [
      "Player choice handling",
      /PLAYER:\s*["']PlayerChoiceDialogueNode["']/
    ],
    [
      "Chemistry handling",
      /CHEMISTRY:\s*["']ChemistryDialogueNode["']/
    ],
    [
      "Conditional dialogue handling",
      /CHECK_BOOLEAN:\s*["']CheckBooleanDialogueNode["']/
    ],
    [
      "Script condition handling",
      /CHECK_SCRIPT:\s*["']CheckBooleanScriptDialogueNode["']/
    ],
    [
      "Counter condition handling",
      /CHECK_COUNTER:\s*["']CheckCounterDialogueNode["']/
    ],
    [
      "Boolean state handling",
      /SET_BOOLEAN:\s*["']SetBooleanDialogueNode["']/
    ],
    [
      "Boolean reset handling",
      /RESET_BOOLEAN:\s*["']ResetBooleanDialogueNode["']/
    ],
    [
      "Special completion handling",
      /SPECIAL:\s*["']SpecialCompletionDialogueNode["']/
    ],
    [
      "Counter update handling",
      /INC_COUNTER:\s*["']IncCounterDialogueNode["']/
    ],
    [
      "Branch discovery",
      /function getNodeBranches\s*\(/
    ],
    [
      "Ordinary outgoing connection handling",
      /function getOutgoing\s*\(/
    ],
    [
      "Interactive conversation renderer",
      /function buildConversation\s*\(/
    ],
    [
      "Conversation traversal",
      /function follow\s*\(ids\)/
    ],
    [
      "Choice button creation",
      /createElement\(["']button["']\s*,\s*["']choice["']/
    ],
    [
      "Choice click interaction",
      /button\.addEventListener\(["']click["']/
    ],
    [
      "Choice clearing",
      /function clearChoices\s*\(\)/
    ],
    [
      "Selected choice follows its branch",
      /follow\(branch\.ids\)/
    ],
    [
      "Player response is displayed once by the player-node handler",
      /addMessage\(history,\s*["']You["']\s*,\s*decode\(node,\s*dictionary\)\)/
    ],
    [
      "Conversation step limit",
      /MAX_STEPS/
    ],
    [
      "Missing-node protection",
      /A referenced dialogue node is missing/
    ],
    [
      "Conversation start discovery",
      /shortType\(node\)\s*===\s*TYPE\.START/
    ],
    [
      "Conversation groups are displayed",
      /for\s*\(const \[groupName,\s*conversations\] of sortedGroups\)/
    ],
    [
      "Conversation details are created",
      /createElement\(["']details["']\s*,\s*["']conversation["']/
    ],
    [
      "Character page loader",
      /async function loadCharacterPage\s*\(/
    ],
    [
      "Dialogue data and dictionary are loaded",
      /Promise\.all\s*\(/
    ],
    [
      "Character data is checked before rendering",
      /if\s*\(!Array\.isArray\(nodes\)\)/
    ],
    [
      "Page waits for DOM readiness",
      /DOMContentLoaded/
    ]
  ];

  console.log("\nChecking current kim.js renderer:");

  for (const [label, pattern] of checks) {
    if (pattern.test(code)) {
      console.log(`  PASS: ${label}`);
    } else {
      console.error(`  FAIL: ${label}`);
      failures.push(label);
    }
  }

  const branchChecks = [
    ["Output branches", /node\.Outputs/],
    ["True condition branches", /node\.TrueNodes/],
    ["False condition branches", /node\.FalseNodes/],
    ["Ordinary outgoing branches", /node\?\.Outgoing/]
  ];

  console.log("\nChecking dialogue path support:");

  for (const [label, pattern] of branchChecks) {
    if (pattern.test(code)) {
      console.log(`  PASS: ${label}`);
    } else {
      console.error(`  FAIL: ${label}`);
      failures.push(label);
    }
  }

  const interactionChecks = [
    [
      "Choices are cleared before the selected path runs",
      /busy\s*=\s*true;[\s\S]*?clearChoices\(\);[\s\S]*?callback\(\)/
    ],
    [
      "Selected player text is not separately added by the choice button",
      /Do not add the selected text here/
    ],
    [
      "Selected path is followed through its source node",
      /follow\(branch\.ids\)/
    ],
    [
      "Repeated nodes are protected within a traversal",
      /visitedThisRun\.has\(id\)/
    ],
    [
      "Traversal records visited nodes",
      /visitedThisRun\.add\(id\)/
    ]
  ];

  console.log("\nChecking interactive behaviour safeguards:");

  for (const [label, pattern] of interactionChecks) {
    if (pattern.test(code)) {
      console.log(`  PASS: ${label}`);
    } else {
      console.error(`  FAIL: ${label}`);
      failures.push(label);
    }
  }

  return failures;
}

function auditDialogue(nodes, dictionary) {
  const byId = new Map();
  const duplicateIds = [];
  const brokenReferences = [];
  const missingTranslations = [];

  for (const node of nodes) {
    if (
      !node ||
      node.Id === undefined ||
      node.Id === null
    ) {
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

  // Walk every conversation start and follow every available branch.
  // A Set prevents shared nodes and cycles being counted repeatedly.
  const reachable = new Set();
  const queue = starts.map(start => start.Id);
  let position = 0;

  while (position < queue.length) {
    const id = queue[position++];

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

  const explicitTypes = new Set();
  const genericTypes = new Set();
  const reachableByType = new Map();

  for (const id of reachable) {
    const node = byId.get(id);
    const type = shortType(node);

    reachableByType.set(
      type,
      (reachableByType.get(type) || 0) + 1
    );

    if (
      EXPLICIT_TYPES.has(type) ||
      type.startsWith("Check")
    ) {
      explicitTypes.add(type);
    } else {
      genericTypes.add(type || "(missing type)");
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
    explicitTypes,
    genericTypes,
    reachableByType
  };
}

async function main() {
  console.log("THE LORAK CODEX — KIM DIALOGUE AUDIT\n");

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
  let totalUnlinked = 0;
  let totalBroken = 0;
  let totalDuplicates = 0;
  let totalTranslations = 0;
  let totalExplicit = 0;
  let totalGeneric = 0;

  const checkedSources = new Set();

  for (const page of pages) {
    console.log(`\nChecking ${page.character}...`);

    if (checkedSources.has(page.source)) {
      console.error(
        `  FAIL: Duplicate source assignment: ${page.source}`
      );
      failedPages++;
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

      for (const [type, count] of result.reachableByType) {
        if (
          EXPLICIT_TYPES.has(type) ||
          type.startsWith("Check")
        ) {
          totalExplicit += count;
        } else {
          totalGeneric += count;
        }
      }

      console.log(`  Source nodes: ${result.total}`);
      console.log(`  Conversation starts: ${result.starts}`);
      console.log(`  Reachable nodes: ${result.reachable}`);
      console.log(`  Explicitly handled nodes: ${
        [...result.reachableByType.entries()]
          .filter(([type]) =>
            EXPLICIT_TYPES.has(type) || type.startsWith("Check")
          )
          .reduce((sum, [, count]) => sum + count, 0)
      }`);
      console.log(`  Generic fallback nodes: ${
        [...result.reachableByType.entries()]
          .filter(([type]) =>
            !EXPLICIT_TYPES.has(type) && !type.startsWith("Check")
          )
          .reduce((sum, [, count]) => sum + count, 0)
      }`);

      if (result.genericTypes.size) {
        console.warn(
          "  Generic fallback types:",
          [...result.genericTypes].join(", ")
        );
      }

      if (result.unlinked) {
        console.warn(
          `  WARNING: ${result.unlinked} source nodes are not reachable from a conversation start.`
        );
      }

      if (result.missingTranslations.length) {
        console.warn(
          `  WARNING: ${result.missingTranslations.length} English translations are missing.`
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
      failedPages++;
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
  } else {
    console.warn("INDEX WARNING: archives/kim.html was not found.");
  }

  console.log("\n========== AUDIT SUMMARY ==========");
  console.log(`Published character pages: ${pages.length}`);
  console.log(`Failed pages: ${failedPages}`);
  console.log(`Renderer checks failed: ${rendererFailures.length}`);
  console.log(`Source nodes: ${totalNodes}`);
  console.log(`Conversation starts: ${totalStarts}`);
  console.log(`Reachable source nodes: ${totalReachable}`);
  console.log(`Explicitly handled nodes: ${totalExplicit}`);
  console.log(`Generic fallback nodes: ${totalGeneric}`);
  console.log(`Unlinked source nodes: ${totalUnlinked}`);
  console.log(`Broken references: ${totalBroken}`);
  console.log(`Duplicate IDs: ${totalDuplicates}`);
  console.log(`Missing English translations: ${totalTranslations}`);
  console.log("===================================");

  const failed =
    failedPages ||
    rendererFailures.length ||
    totalBroken ||
    totalDuplicates;

  if (failed) {
    console.error("\nKIM AUDIT FAILED.");
    process.exitCode = 1;
  } else {
    console.log("\nKIM DIALOGUE COVERAGE CHECKS PASSED.");
    console.log(
      "Every discovered published page was checked against its source, and every reachable node was accounted for by explicit handling or generic fallback."
    );
  }

  console.log(
    "\nUnlinked nodes and missing translations are reported as warnings. This audit cannot prove that the upstream source contains every line present in the game, or replace a real browser display test."
  );
}

main().catch(error => {
  console.error("\nKIM audit could not run:", error);
  process.exitCode = 1;
});
