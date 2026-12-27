"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DATA_ROOT =
  "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";

const DICT_URL = `${DATA_ROOT}/dicts/en.json`;
const KIM_DIR = path.join(process.cwd(), "kim");
const MAX_REPORTED_ITEMS = 100;

const DIALOGUE_TYPES = new Set([
  "DialogueNode",
  "PlayerChoiceDialogueNode"
]);

const CONDITION_TYPES = new Set([
  "CheckBooleanDialogueNode",
  "CheckBooleanScriptDialogueNode",
  "CheckMultiBooleanDialogueNode",
  "CheckCounterDialogueNode"
]);

const END_TYPE = "EndDialogueNode";

function shortType(node) {
  return String(node?.type || "").split("/").pop();
}

function id(value) {
  return String(value);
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
    throw new Error("The kim folder could not be found.");
  }

  return fs.readdirSync(KIM_DIR)
    .filter(file => file.endsWith(".html"))
    .sort()
    .map(file => {
      const html = fs.readFileSync(
        path.join(KIM_DIR, file),
        "utf8"
      );

      const source = html.match(
        /data-kim-file=["']([^"']+)["']/
      );

      const name = html.match(
        /data-kim-name=["']([^"']+)["']/
      );

      if (!source || !name) {
        throw new Error(
          `${file} is missing its KIM character settings.`
        );
      }

      return {
        page: file,
        character: name[1],
        source: source[1]
      };
    });
}

/*
 * Match the renderer's connection rules.
 *
 * Conditional nodes:
 *   - Use Outputs when Outputs is a non-empty array.
 *   - Otherwise use TrueNodes and FalseNodes.
 *
 * All other nodes:
 *   - Use Outgoing only.
 */
function getEdges(node) {
  const edges = [];
  const type = shortType(node);

  function add(ids, kind, label) {
    if (!Array.isArray(ids)) return;

    for (const target of ids) {
      edges.push({
        target: id(target),
        kind,
        label
      });
    }
  }

  if (CONDITION_TYPES.has(type)) {
    if (
      Array.isArray(node.Outputs) &&
      node.Outputs.length > 0
    ) {
      node.Outputs.forEach((output, index) => {
        add(
          output?.Outgoing,
          "output",
          output?.Expression || `Output ${index + 1}`
        );
      });
    } else {
      add(node.TrueNodes, "true", "True condition");
      add(node.FalseNodes, "false", "False condition");
    }
  } else {
    add(node.Outgoing, "outgoing", "Ordinary connection");
  }

  return edges;
}

/*
 * Resolve text using the same general fallback as kim.js:
 * dictionary LocTag, dictionary Content, then literal Content.
 */
function getText(node, dictionary) {
  for (const key of [node?.LocTag, node?.Content]) {
    if (
      key &&
      Object.prototype.hasOwnProperty.call(dictionary, key)
    ) {
      const value = String(dictionary[key] || "").trim();

      if (value) return value;
    }
  }

  if (
    typeof node?.Content === "string" &&
    node.Content.trim() &&
    node.Content !== node.LocTag
  ) {
    return node.Content.trim();
  }

  return "";
}

function printList(title, items, formatter) {
  console.log(`\n${title}: ${items.length}`);

  for (const item of items.slice(0, MAX_REPORTED_ITEMS)) {
    console.log(`  ${formatter(item)}`);
  }

  if (items.length > MAX_REPORTED_ITEMS) {
    console.log(
      `  ...and ${items.length - MAX_REPORTED_ITEMS} more.`
    );
  }
}

function auditCharacter(nodes, dictionary) {
  const byId = new Map();

  const duplicateIds = [];
  const brokenReferences = [];
  const emptyDialogue = [];
  const emptyChoices = [];
  const oneSidedConditions = [];
  const emptyConditions = [];
  const unreachableNodes = [];
  const branchesWithoutEnding = [];
  const mixedConnections = [];
  const cycles = [];

  let dialogueCount = 0;
  let playerChoiceCount = 0;
  let conditionCount = 0;
  let startCount = 0;
  let endCount = 0;
  let totalBranches = 0;

  // Index every source node and identify duplicate IDs.
  for (const node of nodes) {
    if (node?.Id === undefined || node?.Id === null) {
      throw new Error("A source node has no ID.");
    }

    const nodeId = id(node.Id);

    if (byId.has(nodeId)) {
      duplicateIds.push(nodeId);
    } else {
      byId.set(nodeId, node);
    }

    const type = shortType(node);

    if (DIALOGUE_TYPES.has(type)) {
      dialogueCount++;

      if (type === "PlayerChoiceDialogueNode") {
        playerChoiceCount++;
      }

      if (!getText(node, dictionary)) {
        emptyDialogue.push({
          id: nodeId,
          type,
          LocTag: node.LocTag || "",
          Content: node.Content || ""
        });
      }
    }

    if (CONDITION_TYPES.has(type)) {
      conditionCount++;
    }

    if (type === "StartDialogueNode") startCount++;
    if (type === END_TYPE) endCount++;
  }

  // Validate connections using renderer-matching edge rules.
  for (const node of nodes) {
    const nodeId = id(node.Id);
    const type = shortType(node);
    const edges = getEdges(node);

    totalBranches += edges.length;

    for (const edge of edges) {
      if (!byId.has(edge.target)) {
        brokenReferences.push({
          from: nodeId,
          to: edge.target,
          kind: edge.kind
        });
      }
    }

    if (
      type === "PlayerChoiceDialogueNode" &&
      edges.length === 0
    ) {
      emptyChoices.push({
        id: nodeId,
        text: getText(node, dictionary)
      });
    }

    if (CONDITION_TYPES.has(type)) {
      const hasOutputs =
        Array.isArray(node.Outputs) &&
        node.Outputs.length > 0;

      if (hasOutputs) {
        const hasOutputTargets = node.Outputs.some(
          output =>
            Array.isArray(output?.Outgoing) &&
            output.Outgoing.length > 0
        );

        if (!hasOutputTargets) {
          emptyConditions.push({
            id: nodeId,
            type
          });
        }
      } else {
        const hasTrue =
          Array.isArray(node.TrueNodes) &&
          node.TrueNodes.length > 0;

        const hasFalse =
          Array.isArray(node.FalseNodes) &&
          node.FalseNodes.length > 0;

        if (!hasTrue && !hasFalse) {
          emptyConditions.push({
            id: nodeId,
            type
          });
        } else if (hasTrue !== hasFalse) {
          oneSidedConditions.push({
            id: nodeId,
            type,
            hasTrue,
            hasFalse
          });
        }
      }
    }

    // Mixed target types are reported for review, not treated
    // as automatic errors.
    if (edges.length > 1) {
      const targetTypes = edges.map(edge => {
        const target = byId.get(edge.target);
        return target ? shortType(target) : "MISSING";
      });

      if (new Set(targetTypes).size > 1) {
        mixedConnections.push({
          id: nodeId,
          type,
          targets: edges.map((edge, index) => ({
            id: edge.target,
            type: targetTypes[index],
            kind: edge.kind
          }))
        });
      }
    }
  }

  // Find all nodes reachable from conversation starts.
  const starts = nodes.filter(
    node => shortType(node) === "StartDialogueNode"
  );

  const reachable = new Set();
  const queue = starts.map(node => id(node.Id));

  for (let position = 0; position < queue.length; position++) {
    const currentId = queue[position];

    if (reachable.has(currentId)) continue;

    const node = byId.get(currentId);
    if (!node) continue;

    reachable.add(currentId);

    for (const edge of getEdges(node)) {
      if (
        byId.has(edge.target) &&
        !reachable.has(edge.target)
      ) {
        queue.push(edge.target);
      }
    }
  }

  for (const node of nodes) {
    const nodeId = id(node.Id);

    if (!reachable.has(nodeId)) {
      unreachableNodes.push({
        id: nodeId,
        type: shortType(node)
      });
    }
  }

  // Work backwards from ending nodes to find nodes that
  // cannot reach any ending.
  const reverse = new Map();

  // First create an empty reverse-link list for EVERY node.
  for (const node of nodes) {
    reverse.set(id(node.Id), []);
  }

  // Then add incoming links after all map entries exist.
  for (const node of nodes) {
    const previousId = id(node.Id);

    for (const edge of getEdges(node)) {
      if (!byId.has(edge.target)) continue;

      reverse.get(edge.target).push(previousId);
    }
  }

  const canReachEnd = new Set(
    nodes
      .filter(node => shortType(node) === END_TYPE)
      .map(node => id(node.Id))
  );

  const reverseQueue = [...canReachEnd];

  for (
    let position = 0;
    position < reverseQueue.length;
    position++
  ) {
    const currentId = reverseQueue[position];

    for (const previousId of reverse.get(currentId) || []) {
      if (canReachEnd.has(previousId)) continue;

      canReachEnd.add(previousId);
      reverseQueue.push(previousId);
    }
  }

  // Report every branch whose target cannot reach an ending.
  for (const node of nodes) {
    const nodeId = id(node.Id);

    for (const edge of getEdges(node)) {
      if (!byId.has(edge.target)) continue;

      if (!canReachEnd.has(edge.target)) {
        branchesWithoutEnding.push({
          from: nodeId,
          to: edge.target,
          sourceType: shortType(node),
          targetType: shortType(byId.get(edge.target)),
          kind: edge.kind
        });
      }
    }
  }

  // Detect cycles. These are reported for investigation,
  // not automatically classified as defects.
  const visiting = new Set();
  const visited = new Set();
  const cycleKeys = new Set();

  function visit(currentId, route) {
    if (visiting.has(currentId)) {
      const index = route.indexOf(currentId);
      const cycle = [
        ...route.slice(index),
        currentId
      ];

      const key = [...cycle].sort().join(",");

      if (!cycleKeys.has(key)) {
        cycleKeys.add(key);
        cycles.push(cycle);
      }

      return;
    }

    if (visited.has(currentId)) return;

    visiting.add(currentId);

    const node = byId.get(currentId);

    if (node) {
      for (const edge of getEdges(node)) {
        if (byId.has(edge.target)) {
          visit(edge.target, [...route, currentId]);
        }
      }
    }

    visiting.delete(currentId);
    visited.add(currentId);
  }

  for (const node of nodes) {
    const nodeId = id(node.Id);

    if (!visited.has(nodeId)) {
      visit(nodeId, []);
    }
  }

  return {
    total: nodes.length,
    starts: startCount,
    ends: endCount,
    dialogueCount,
    playerChoiceCount,
    conditionCount,
    totalBranches,
    reachable: reachable.size,
    unreachableNodes,
    duplicateIds,
    brokenReferences,
    emptyDialogue,
    emptyChoices,
    emptyConditions,
    oneSidedConditions,
    mixedConnections,
    branchesWithoutEnding,
    cycles
  };
}

function printReport(character, result) {
  console.log("\n========================================");
  console.log(`CHARACTER: ${character}`);
  console.log("========================================");

  console.log(`Source nodes: ${result.total}`);
  console.log(`Conversation starts: ${result.starts}`);
  console.log(`Ending nodes: ${result.ends}`);
  console.log(`Dialogue nodes: ${result.dialogueCount}`);
  console.log(`Player-choice nodes: ${result.playerChoiceCount}`);
  console.log(`Conditional nodes: ${result.conditionCount}`);
  console.log(`Source connections: ${result.totalBranches}`);
  console.log(`Reachable nodes: ${result.reachable}`);
  console.log(`Unreachable nodes: ${result.unreachableNodes.length}`);

  printList(
    "Dialogue nodes without resolved English text",
    result.emptyDialogue,
    item => `${item.id} [${item.type}]`
  );

  printList(
    "Player choices without a continuation",
    result.emptyChoices,
    item => `${item.id}: ${item.text || "(no text)"}`
  );

  printList(
    "Conditions without any branches",
    result.emptyConditions,
    item => `${item.id} [${item.type}]`
  );

  printList(
    "Conditions with only one true/false side (review)",
    result.oneSidedConditions,
    item =>
      `${item.id} [${item.type}] true=${item.hasTrue}, false=${item.hasFalse}`
  );

  printList(
    "Mixed outgoing connections (review)",
    result.mixedConnections,
    item =>
      `${item.id} [${item.type}] -> ` +
      item.targets.map(target =>
        `${target.id} [${target.type}]`
      ).join(", ")
  );

  printList(
    "Branches with no possible route to an ending",
    result.branchesWithoutEnding,
    item =>
      `${item.from} -> ${item.to} ` +
      `[${item.sourceType} -> ${item.targetType}; ${item.kind}]`
  );

  printList(
    "Unreachable source nodes",
    result.unreachableNodes,
    item => `${item.id} [${item.type}]`
  );

  printList(
    "Duplicate source IDs",
    result.duplicateIds,
    item => item
  );

  printList(
    "Broken source references",
    result.brokenReferences,
    item => `${item.from} -> ${item.to} (${item.kind})`
  );

  printList(
    "Detected source cycles (review, not automatic failures)",
    result.cycles,
    cycle => cycle.join(" -> ")
  );
}

async function main() {
  console.log("THE LORAK CODEX");
  console.log("KIM DIALOGUE PATH AUDIT");
  console.log("----------------------------------------");

  const pages = discoverPages();

  if (!pages.length) {
    throw new Error("No KIM character pages were found.");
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

  const checkedSources = new Set();

  let failedCharacters = 0;
  let totalNodes = 0;
  let totalStarts = 0;
  let totalDialogue = 0;
  let totalChoices = 0;
  let totalConditions = 0;
  let totalBroken = 0;
  let totalDuplicates = 0;
  let totalMissingText = 0;
  let totalUnreachable = 0;
  let totalNoEnding = 0;
  let totalOneSided = 0;

  for (const page of pages) {
    console.log(`\nChecking ${page.character} (${page.page})`);

    if (checkedSources.has(page.source)) {
      console.error(
        `FAIL: Duplicate source assignment: ${page.source}`
      );
      failedCharacters++;
      continue;
    }

    checkedSources.add(page.source);

    try {
      const filename =
        `${page.source}Dialogue_rom.dialogue.json`;

      const nodes = await fetchJson(
        `${DATA_ROOT}/data/${filename}`,
        `${page.character} dialogue source`
      );

      if (!Array.isArray(nodes)) {
        throw new Error("Dialogue source is not an array.");
      }

      const result = auditCharacter(nodes, dictionary);

      printReport(page.character, result);

      totalNodes += result.total;
      totalStarts += result.starts;
      totalDialogue += result.dialogueCount;
      totalChoices += result.playerChoiceCount;
      totalConditions += result.conditionCount;
      totalBroken += result.brokenReferences.length;
      totalDuplicates += result.duplicateIds.length;
      totalMissingText += result.emptyDialogue.length;
      totalUnreachable += result.unreachableNodes.length;
      totalNoEnding += result.branchesWithoutEnding.length;
      totalOneSided += result.oneSidedConditions.length;

      if (
        result.brokenReferences.length ||
        result.duplicateIds.length ||
        result.emptyChoices.length ||
        result.emptyConditions.length
      ) {
        failedCharacters++;
      }

    } catch (error) {
      failedCharacters++;
      console.error(`FAILED: ${error.message}`);
    }
  }

  console.log("\n========================================");
  console.log("FINAL KIM PATH AUDIT SUMMARY");
  console.log("========================================");

  console.log(`Character pages checked: ${pages.length}`);
  console.log(`Failed character audits: ${failedCharacters}`);
  console.log(`Total source nodes: ${totalNodes}`);
  console.log(`Conversation starts: ${totalStarts}`);
  console.log(`Dialogue nodes: ${totalDialogue}`);
  console.log(`Player-choice nodes: ${totalChoices}`);
  console.log(`Conditional nodes: ${totalConditions}`);
  console.log(`Broken references: ${totalBroken}`);
  console.log(`Duplicate IDs: ${totalDuplicates}`);
  console.log(`Dialogue nodes without resolved English text: ${totalMissingText}`);
  console.log(`Unreachable nodes: ${totalUnreachable}`);
  console.log(`Branches without a route to an ending: ${totalNoEnding}`);
  console.log(`One-sided conditions (review): ${totalOneSided}`);

  console.log("----------------------------------------");

  if (failedCharacters) {
    console.error("KIM PATH AUDIT: REVIEW REQUIRED.");
    process.exitCode = 1;
  } else {
    console.log("KIM PATH AUDIT: STRUCTURAL CHECKS PASSED.");
  }

  console.log(
    "\nIMPORTANT: This is a source-graph audit. It does not claim to have clicked every choice in the browser renderer. Cycles, one-sided conditions, mixed connections, and unreachable nodes require review before being classified as defects."
  );
}

main().catch(error => {
  console.error("\nKIM path audit could not run:", error);
  process.exitCode = 1;
});