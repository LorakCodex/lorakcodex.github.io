
"use strict";

const DATA_ROOT =
  "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";

const CHARACTERS = [
  "Aoi",
  "Arthur",
  "Eleanor",
  "Flare",
  "Hex",
  "Jabir",
  "Kaya",
  "Lettie",
  "Lyon",
  "Loid",
  "Marie",
  "Minerva",
  "MinervaVelemir",
  "Quincy",
  "Roathe",
  "Velimir"
];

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
      ...(node.TrueNodes || []).map(id => ({
        id,
        label: "True"
      })),
      ...(node.FalseNodes || []).map(id => ({
        id,
        label: "False"
      }))
    ];
  }

  return (node.Outgoing || []).map(id => ({
    id,
    label: ""
  }));
}

function hasMissingTranslation(node, dictionary) {
  const type = shortType(node);

  if (
    type !== "DialogueNode" &&
    type !== "PlayerChoiceDialogueNode"
  ) {
    return false;
  }

  const key = node.LocTag || node.Content;

  return Boolean(
    key &&
    String(key).startsWith("/Lotus/Language/") &&
    !Object.prototype.hasOwnProperty.call(dictionary, key)
  );
}

async function fetchJson(url, label) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`${label}: HTTP ${response.status}`);
  }

  return response.json();
}

function auditCharacter(nodes, dictionary) {
  const byId = new Map();
  const duplicateIds = [];
  const missingReferences = [];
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

    if (hasMissingTranslation(node, dictionary)) {
      missingTranslations.push(node.Id);
    }

    for (const branch of getBranches(node)) {
      if (!byId.has(branch.id)) {
        missingReferences.push({
          from: node.Id,
          to: branch.id
        });
      }
    }
  }

  const reachable = new Set();
  const queue = starts.map(node => node.Id);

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
    missingReferences,
    duplicateIds,
    missingTranslations,
    unknownTypes
  };
}

async function main() {
  console.log("Lorak Codex — KIM Dialogue Audit");

  const dictionary = await fetchJson(
    `${DATA_ROOT}/dicts/en.json`,
    "English dictionary"
  );

  if (
    !dictionary ||
    typeof dictionary !== "object" ||
    Array.isArray(dictionary)
  ) {
    throw new Error("English dictionary has an unexpected format.");
  }

  let failed = 0;
  let totalNodes = 0;
  let brokenReferences = 0;
  let duplicateIds = 0;
  let missingTranslations = 0;
  let unlinkedNodes = 0;
  let unknownTypes = 0;

  for (const character of CHARACTERS) {
    const filename = `${character}Dialogue_rom.dialogue.json`;
    const url = `${DATA_ROOT}/data/${filename}`;

    try {
      const nodes = await fetchJson(url, character);

      if (!Array.isArray(nodes)) {
        throw new Error("Dialogue data is not an array.");
      }

      const result = auditCharacter(nodes, dictionary);

      totalNodes += result.total;
      brokenReferences += result.missingReferences.length;
      duplicateIds += result.duplicateIds.length;
      missingTranslations += result.missingTranslations.length;
      unlinkedNodes += result.unlinked;
      unknownTypes += result.unknownTypes.length;

      console.log(
        `${character}: ${result.total} nodes; ` +
        `${result.starts} starts; ` +
        `${result.reachable} reachable`
      );

      if (result.missingReferences.length) {
        console.error("  Broken references:", result.missingReferences);
      }

      if (result.duplicateIds.length) {
        console.error("  Duplicate IDs:", result.duplicateIds);
      }

      if (result.missingTranslations.length) {
        console.warn(
          `  Missing translations: ${result.missingTranslations.length}`
        );
      }

      if (result.unlinked) {
        console.warn(`  Unlinked nodes: ${result.unlinked}`);
      }

      if (result.unknownTypes.length) {
        console.warn("  Unknown node types:", result.unknownTypes);
      }
    } catch (error) {
      failed++;
      console.error(`${character} FAILED: ${error.message}`);
    }
  }

  console.log("\n========== AUDIT SUMMARY ==========");
  console.log(`Characters: ${CHARACTERS.length}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total nodes: ${totalNodes}`);
  console.log(`Broken references: ${brokenReferences}`);
  console.log(`Duplicate IDs: ${duplicateIds}`);
  console.log(`Missing translations: ${missingTranslations}`);
  console.log(`Unlinked nodes: ${unlinkedNodes}`);
  console.log(`Unknown node types: ${unknownTypes}`);

  if (failed || brokenReferences || duplicateIds) {
    console.error("\nKIM audit FAILED.");
    process.exitCode = 1;
  } else {
    console.log("\nKIM audit completed.");
  }

  console.log(
    "This checks source structure and translations, not whether every in-game line has been discovered."
  );
}

main().catch(error => {
  console.error("Audit could not run:", error);
  process.exitCode = 1;
});
