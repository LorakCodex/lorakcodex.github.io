
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = process.cwd();
const KIM_DIR = path.join(ROOT, "kim");
const BASE_URL = "http://127.0.0.1:4173";

const DATA_ROOT =
  "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";

const DICT_URL = `${DATA_ROOT}/dicts/en.json`;
const LOAD_TIMEOUT = 90000;

const MAX_PATHS_PER_CONVERSATION = 30;
const MAX_TOTAL_PATHS = 3000;
const MAX_PATH_DEPTH = 40;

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

function normalise(value) {
  return String(value || "")
    .replace(/^•\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function shortType(node) {
  return String(node?.type || "").split("/").pop();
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

async function fetchJson(url, label) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`${label}: HTTP ${response.status}`);
  }

  return response.json();
}

function decode(node, dictionary) {
  const keys = [node?.LocTag, node?.Content];

  for (const key of keys) {
    if (
      key &&
      Object.prototype.hasOwnProperty.call(dictionary, key)
    ) {
      return dictionary[key];
    }
  }

  for (const key of keys) {
    if (key && !String(key).startsWith("/Lotus/Language/")) {
      return key;
    }
  }

  if (node?.LocTag || node?.Content) {
    return "[English localisation unavailable]";
  }

  return "";
}

function inferSpeaker(node, fallback) {
  if (node?.Speaker) return node.Speaker;

  const match = String(node?.LocTag || "")
    .match(/(?:Txt|Message)([A-Za-z]+)_/);

  if (!match) return fallback;

  const names = {
    Aoi: "Aoi",
    Arthur: "Arthur",
    Eleanor: "Eleanor",
    Amir: "Amir",
    Jabir: "Amir",
    Lettie: "Lettie",
    Quincy: "Quincy",
    Flare: "Flare",
    Kaya: "Kaya",
    Lyon: "Lyon",
    Marie: "Marie",
    Roathe: "Roathe",
    Loid: "Loid",
    Minerva: "Minerva",
    Velimir: "Velimir",
    MinVel: "Minerva / Velimir",
    Hex: "The Hex"
  };

  return names[match[1]] || fallback;
}

function getOutgoing(node) {
  return Array.isArray(node?.Outgoing)
    ? node.Outgoing.map(String)
    : [];
}

function getBranches(node) {
  let branches = [];

  if (
    Array.isArray(node.Outputs) &&
    node.Outputs.length
  ) {
    branches = node.Outputs.map((output, index) => ({
      kind: "output",
      label: output.Expression || `Path ${index + 1}`,
      targets: Array.isArray(output.Outgoing)
        ? output.Outgoing.map(String)
        : []
    }));
  } else if (
    Array.isArray(node.TrueNodes) ||
    Array.isArray(node.FalseNodes)
  ) {
    branches = [
      {
        kind: "true",
        label: "Condition is true",
        targets: Array.isArray(node.TrueNodes)
          ? node.TrueNodes.map(String)
          : []
      },
      {
        kind: "false",
        label: "Condition is false",
        targets: Array.isArray(node.FalseNodes)
          ? node.FalseNodes.map(String)
          : []
      }
    ];
  }

  return branches.filter(branch => branch.targets.length > 0);
}

function checkRenderedMessages(
  messages,
  byId,
  dictionary,
  characterName
) {
  const problems = [];

  for (const message of messages) {
    const nodeId = String(message.nodeId || "");

    if (!nodeId) {
      problems.push("A rendered dialogue message has no source node ID.");
      continue;
    }

    const node = byId.get(nodeId);

    if (!node) {
      problems.push(
        `Rendered message refers to missing source node ${nodeId}.`
      );
      continue;
    }

    const type = shortType(node);

    if (!DIALOGUE_TYPES.has(type)) {
      problems.push(
        `Rendered node ${nodeId} has unexpected source type ${type}.`
      );
      continue;
    }

    const expectedText = normalise(decode(node, dictionary));
    const actualText = normalise(message.text);

    if (expectedText !== actualText) {
      problems.push(
        `Text mismatch at node ${nodeId}: ` +
        `source="${expectedText}" browser="${actualText}".`
      );
    }

    const expectedSpeaker =
      type === "PlayerChoiceDialogueNode"
        ? "You"
        : inferSpeaker(node, characterName);

    if (
      normalise(expectedSpeaker) !==
      normalise(message.speaker)
    ) {
      problems.push(
        `Speaker mismatch at node ${nodeId}: ` +
        `source="${expectedSpeaker}" browser="${message.speaker}".`
      );
    }
  }

  return problems;
}

function checkRenderedChoices(choices, byId) {
  const problems = [];

  for (const choice of choices) {
    let targets;

    try {
      targets = JSON.parse(choice.targets || "[]");
    } catch (_) {
      problems.push("A choice has invalid target metadata.");
      continue;
    }

    if (!Array.isArray(targets) || !targets.length) {
      problems.push(
        `Choice "${choice.label}" has no recorded targets.`
      );
      continue;
    }

    for (const target of targets) {
      if (!byId.has(String(target))) {
        problems.push(
          `Choice "${choice.label}" points to missing node ${target}.`
        );
      }
    }

    if (choice.kind === "outgoing") {
      continue;
    }

    const sourceId = String(choice.sourceId || "");
    const source = byId.get(sourceId);

    if (!source) {
      problems.push(
        `Choice "${choice.label}" has missing condition source ${sourceId}.`
      );
      continue;
    }

    if (!CONDITION_TYPES.has(shortType(source))) {
      problems.push(
        `Choice source ${sourceId} is not a conditional node.`
      );
      continue;
    }

    const matchingBranch = getBranches(source).find(
      branch =>
        branch.kind === choice.kind &&
        JSON.stringify(branch.targets) === JSON.stringify(
          targets.map(String)
        )
    );

    if (!matchingBranch) {
      problems.push(
        `Choice "${choice.label}" does not match ` +
        `the ${choice.kind} branch of source node ${sourceId}.`
      );
    }
  }

  return problems;
}

async function waitForCharacterPage(page) {
  await page.waitForFunction(() => {
    const status = document.querySelector("#kim-status");

    if (!status) return false;

    const message = status.textContent.trim();

    return message.length > 0 &&
      !/^Loading conversations/i.test(message);
  }, null, { timeout: LOAD_TIMEOUT });

  const status = await page.locator("#kim-status").textContent();

  if (/^KIM could not load:/i.test(status || "")) {
    throw new Error(status);
  }
}

async function openConversation(page, conversationId) {
  const matches = await page.locator(
    "details.conversation"
  ).evaluateAll(elements =>
    elements.map((element, index) => ({
      index,
      title: element.querySelector(":scope > summary")
        ?.textContent.trim() || ""
    }))
  );

  const match = matches.find(
    item => item.title === conversationId
  );

  if (!match) {
    throw new Error(
      `Conversation "${conversationId}" was not found.`
    );
  }

  const item = page.locator(
    "details.conversation"
  ).nth(match.index);

  if (!(await item.evaluate(element => element.open))) {
    await item.locator(":scope > summary").click();
  }
}

async function inspectConversation(page, conversationId) {
  return page.evaluate(id => {
    const conversation = [
      ...document.querySelectorAll("details.conversation")
    ].find(element =>
      element.querySelector(":scope > summary")
        ?.textContent.trim() === id
    );

    if (!conversation) {
      return { found: false };
    }

    const history = conversation.querySelector(
      ".conversation-history"
    );

    const choices = conversation.querySelector(
      ".conversation-choices"
    );

    const messages = [
      ...(history?.querySelectorAll(".message") || [])
    ].map(message => ({
      nodeId: message.dataset.kimNodeId || "",
      speaker: message.querySelector(".speaker")
        ?.textContent.trim() || "",
      text: message.querySelector(".message-text")
        ?.textContent.trim() || ""
    }));

    const buttons = [
      ...(choices?.querySelectorAll("button.choice") || [])
    ].map(button => ({
      label: button.textContent.trim(),
      kind: button.dataset.kimChoiceKind || "",
      sourceId: button.dataset.kimChoiceSourceId || "",
      targets: button.dataset.kimChoiceTargets || ""
    }));

    return {
      found: true,
      messages,
      choices: buttons
    };
  }, conversationId);
}

async function replayPath(
  page,
  file,
  conversationId,
  sequence
) {
  const response = await page.goto(
    `${BASE_URL}/kim/${file}`,
    {
      waitUntil: "domcontentloaded",
      timeout: LOAD_TIMEOUT
    }
  );

  if (!response || !response.ok()) {
    throw new Error(`${file} did not load successfully.`);
  }

  await waitForCharacterPage(page);
  await openConversation(page, conversationId);

  const conversation = page.locator(
    "details.conversation"
  ).filter({
    has: page.locator(":scope > summary", {
      hasText: conversationId
    })
  });

  for (let step = 0; step < sequence.length; step++) {
    const buttons = conversation.locator(
      ".conversation-choices button.choice"
    );

    const count = await buttons.count();
    const selectedIndex = sequence[step];

    if (selectedIndex >= count) {
      throw new Error(
        `Path changed at step ${step + 1}: ` +
        `expected choice ${selectedIndex + 1}, found ${count}.`
      );
    }

    await buttons.nth(selectedIndex).click();
    await page.waitForTimeout(30);
  }

  return inspectConversation(page, conversationId);
}

async function testPageDisplay(browser, file) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }
  });

  const errors = [];

  page.on("pageerror", error => {
    errors.push(error.message);
  });

  try {
    const response = await page.goto(
      `${BASE_URL}/kim/${file}`,
      {
        waitUntil: "domcontentloaded",
        timeout: LOAD_TIMEOUT
      }
    );

    if (!response || !response.ok()) {
      throw new Error(
        "Character page did not load successfully."
      );
    }

    await waitForCharacterPage(page);

    const results = await page.evaluate(() => ({
      status: document.querySelector("#kim-status")
        ?.textContent.trim() || "",
      conversations: document.querySelectorAll(
        "details.conversation"
      ).length,
      horizontalOverflow:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth
    }));

    if (!results.conversations) {
      throw new Error("No conversations were displayed.");
    }

    if (results.horizontalOverflow) {
      throw new Error("Mobile horizontal overflow detected.");
    }

    if (errors.length) {
      throw new Error(errors.join("; "));
    }

    console.log(
      `  PASS: Page loaded; ${results.conversations} conversations found.`
    );

    return results.conversations;

  } finally {
    await page.close();
  }
}

async function auditConversation(
  page,
  file,
  conversationId,
  state,
  source
) {
  const pending = [[]];
  const visited = new Set();

  let pathsTested = 0;
  let choicesTested = 0;
  let deepestPath = 0;
  let truncated = false;
  let messageChecks = 0;
  let choiceChecks = 0;

  while (
    pending.length &&
    pathsTested < MAX_PATHS_PER_CONVERSATION &&
    state.totalPaths < MAX_TOTAL_PATHS
  ) {
    const sequence = pending.shift();
    const key = sequence.join(",");

    if (visited.has(key)) continue;
    visited.add(key);

    if (sequence.length > MAX_PATH_DEPTH) {
      truncated = true;
      continue;
    }

    const result = await replayPath(
      page,
      file,
      conversationId,
      sequence
    );

    if (!result.found) {
      throw new Error(
        `Could not inspect ${conversationId}.`
      );
    }

    pathsTested++;
    state.totalPaths++;
    deepestPath = Math.max(
      deepestPath,
      sequence.length
    );

    const messageProblems = checkRenderedMessages(
      result.messages,
      source.byId,
      source.dictionary,
      source.character
    );

    const choiceProblems = checkRenderedChoices(
      result.choices,
      source.byId
    );

    messageChecks += result.messages.length;
    choiceChecks += result.choices.length;

    if (messageProblems.length || choiceProblems.length) {
      throw new Error(
        [...messageProblems, ...choiceProblems].join(" | ")
      );
    }

    const buttons = result.choices || [];

    if (!buttons.length) {
      continue;
    }

    if (sequence.length >= MAX_PATH_DEPTH) {
      truncated = true;
      continue;
    }

    for (let index = 0; index < buttons.length; index++) {
      pending.push([...sequence, index]);
      choicesTested++;
    }
  }

  if (pending.length) {
    truncated = true;
  }

  if (state.totalPaths >= MAX_TOTAL_PATHS) {
    state.globalLimitReached = true;
  }

  return {
    pathsTested,
    choicesTested,
    deepestPath,
    truncated,
    messageChecks,
    choiceChecks
  };
}

async function main() {
  console.log("THE LORAK CODEX");
  console.log("KIM SOURCE-TO-BROWSER DIALOGUE AUDIT");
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

  const browser = await chromium.launch({
    headless: true
  });

  const state = {
    totalPaths: 0,
    globalLimitReached: false
  };

  let failures = 0;
  let totalConversations = 0;
  let totalChoicesTested = 0;
  let totalTruncated = 0;
  let totalMessageChecks = 0;
  let totalChoiceChecks = 0;

  try {
    for (const pageInfo of pages) {
      const {
        page: file,
        character,
        source: sourceName
      } = pageInfo;

      console.log("\n========================================");
      console.log(`CHARACTER PAGE: ${file}`);
      console.log("========================================");

      let nodes;

      try {
        const filename =
          `${sourceName}Dialogue_rom.dialogue.json`;

        nodes = await fetchJson(
          `${DATA_ROOT}/data/${filename}`,
          `${character} dialogue source`
        );

        if (!Array.isArray(nodes)) {
          throw new Error(
            "Dialogue source is not an array."
          );
        }

      } catch (error) {
        failures++;
        console.error(
          `  FAIL: Could not load source data: ${error.message}`
        );
        continue;
      }

      const byId = new Map();

      for (const node of nodes) {
        if (
          node?.Id === undefined ||
          node?.Id === null
        ) {
          failures++;
          console.error("  FAIL: Source node without an ID.");
          continue;
        }

        const id = String(node.Id);

        if (byId.has(id)) {
          failures++;
          console.error(
            `  FAIL: Duplicate source node ID ${id}.`
          );
        } else {
          byId.set(id, node);
        }
      }

      const source = {
        byId,
        dictionary,
        character
      };

      await testPageDisplay(
        browser,
        file
      );

      const page = await browser.newPage({
        viewport: { width: 390, height: 844 }
      });

      const errors = [];

      page.on("pageerror", error => {
        errors.push(error.message);
      });

      try {
        await page.goto(
          `${BASE_URL}/kim/${file}`,
          {
            waitUntil: "domcontentloaded",
            timeout: LOAD_TIMEOUT
          }
        );

        await waitForCharacterPage(page);

        const conversationIds = await page.locator(
          "details.conversation > summary"
        ).allTextContents();

        console.log(
          `  Conversations discovered: ${conversationIds.length}`
        );

        for (const rawId of conversationIds) {
          if (state.globalLimitReached) {
            console.log("  GLOBAL PATH LIMIT REACHED.");
            break;
          }

          const conversationId = rawId.trim();

          try {
            const result = await auditConversation(
              page,
              file,
              conversationId,
              state,
              source
            );

            totalConversations++;
            totalChoicesTested += result.choicesTested;
            totalMessageChecks += result.messageChecks;
            totalChoiceChecks += result.choiceChecks;

            if (result.truncated) {
              totalTruncated++;
            }

            console.log(
              `  PASS: ${conversationId}: ` +
              `${result.pathsTested} paths, ` +
              `${result.messageChecks} message checks, ` +
              `${result.choiceChecks} choice checks, ` +
              `depth ${result.deepestPath}` +
              (result.truncated ? " (LIMITED)" : "")
            );

          } catch (error) {
            failures++;

            console.error(
              `  FAIL: ${conversationId}: ${error.message}`
            );
          }
        }

        if (errors.length) {
          failures++;

          console.error(
            `  FAIL: Browser JavaScript errors: ${errors.join("; ")}`
          );
        }

      } finally {
        await page.close();
      }
    }

  } finally {
    await browser.close();
  }

  console.log("\n========================================");
  console.log("KIM SOURCE-TO-BROWSER AUDIT SUMMARY");
  console.log("========================================");

  console.log(`Character pages discovered: ${pages.length}`);
  console.log(`Conversations explored: ${totalConversations}`);
  console.log(`Dialogue paths replayed: ${state.totalPaths}`);
  console.log(`Rendered message checks: ${totalMessageChecks}`);
  console.log(`Rendered choice checks: ${totalChoiceChecks}`);
  console.log(`Choice branches discovered: ${totalChoicesTested}`);
  console.log(`Conversations limited: ${totalTruncated}`);
  console.log(`Failed checks: ${failures}`);
  console.log(`Global path limit reached: ${state.globalLimitReached}`);

  console.log("----------------------------------------");

  if (failures) {
    console.error("KIM SOURCE-TO-BROWSER AUDIT FAILED.");
    process.exitCode = 1;
  } else if (
    totalTruncated ||
    state.globalLimitReached
  ) {
    console.log(
      "KIM AUDIT COMPLETED WITH UNTESTED PATHS."
    );
  } else {
    console.log(
      "KIM SOURCE-TO-BROWSER AUDIT PASSED."
    );
  }

  console.log(
    "\nNOTE: Every rendered message on a tested path is checked against its source node. Conditional choices are checked against their source branches. A limited result does not prove every possible dialogue path was explored."
  );
}

main().catch(error => {
  console.error("\nBrowser audit could not run:", error);
  process.exitCode = 1;
});
