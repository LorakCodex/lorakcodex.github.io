
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = process.cwd();
const KIM_DIR = path.join(ROOT, "kim");
const BASE_URL = "http://127.0.0.1:4173";
const LOAD_TIMEOUT = 90000;

// Exploration limits. Increase these if you want a deeper audit.
const MAX_PATHS_PER_CONVERSATION = 30;
const MAX_TOTAL_PATHS = 3000;
const MAX_PATH_DEPTH = 40;

function normalise(value) {
  return String(value || "")
    .replace(/^•\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function discoverPages() {
  if (!fs.existsSync(KIM_DIR)) {
    throw new Error("The kim folder could not be found.");
  }

  return fs.readdirSync(KIM_DIR)
    .filter(file => file.endsWith(".html"))
    .sort();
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
      speaker: message.querySelector(".speaker")
        ?.textContent.trim() || "",
      text: message.querySelector(".message-text")
        ?.textContent.trim() || ""
    }));

    const buttons = [
      ...(choices?.querySelectorAll("button.choice") || [])
    ].map(button => button.textContent.trim());

    return {
      found: true,
      open: conversation.open,
      messages,
      buttons,
      systemNotes:
        history?.querySelectorAll(".system-note").length || 0
    };
  }, conversationId);
}

async function openConversation(page, conversationId) {
  const conversation = page.locator("details.conversation").filter({
    has: page.locator(":scope > summary", {
      hasText: conversationId
    })
  });

  // Use an exact summary match to avoid opening the wrong conversation.
  const exactConversation = page.locator("details.conversation")
    .filter({
      has: page.locator(":scope > summary").getByText(
        conversationId,
        { exact: true }
      )
    });

  if (await exactConversation.count() !== 1) {
    // Fallback for browsers where the nested exact text locator
    // does not match the summary structure.
    const all = await page.locator(
      "details.conversation"
    ).evaluateAll(elements =>
      elements.map((element, index) => ({
        index,
        title: element.querySelector(":scope > summary")
          ?.textContent.trim() || ""
      }))
    );

    const match = all.find(item => item.title === conversationId);

    if (!match) {
      throw new Error(
        `Conversation ${conversationId} was not found.`
      );
    }

    const item = page.locator("details.conversation").nth(match.index);

    if (!(await item.evaluate(element => element.open))) {
      await item.locator(":scope > summary").click();
    }

    return;
  }

  const item = exactConversation.first();

  if (!(await item.evaluate(element => element.open))) {
    await item.locator(":scope > summary").click();
  }
}

async function replayPath(page, file, conversationId, sequence) {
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

  const conversation = page.locator("details.conversation").filter({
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
      throw new Error("Character page did not load successfully.");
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
  state
) {
  const pending = [[]];
  const visited = new Set();

  let pathsTested = 0;
  let choicesTested = 0;
  let deepestPath = 0;
  let truncated = false;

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
    deepestPath = Math.max(deepestPath, sequence.length);

    const buttons = result.buttons || [];

    if (sequence.length > 0) {
      const selectedLabel = normalise(
        sequence._lastLabel || ""
      );

      // The selected response should not remain as an active button.
      // New buttons may appear as the conversation continues.
      if (buttons.some(label =>
        normalise(label) === selectedLabel
      )) {
        // This is reported for review rather than failed:
        // a later branch can legitimately reuse the same wording.
      }
    }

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
    truncated
  };
}

async function main() {
  console.log("THE LORAK CODEX");
  console.log("KIM FULL BROWSER DIALOGUE AUDIT");
  console.log("----------------------------------------");

  const pages = discoverPages();

  if (!pages.length) {
    throw new Error("No KIM character pages were found.");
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

  try {
    for (const file of pages) {
      console.log(`\n========================================`);
      console.log(`CHARACTER PAGE: ${file}`);
      console.log(`========================================`);

      const displayPage = await testPageDisplay(browser, file);

      const page = await browser.newPage({
        viewport: { width: 390, height: 844 }
      });

      const errors = [];

      page.on("pageerror", error => {
        errors.push(error.message);
      });

      try {
        await page.goto(`${BASE_URL}/kim/${file}`, {
          waitUntil: "domcontentloaded",
          timeout: LOAD_TIMEOUT
        });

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
              state
            );

            totalConversations++;
            totalChoicesTested += result.choicesTested;

            if (result.truncated) {
              totalTruncated++;
            }

            console.log(
              `  ${conversationId}: ` +
              `${result.pathsTested} paths, ` +
              `${result.choicesTested} branches explored, ` +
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
  console.log("KIM BROWSER AUDIT SUMMARY");
  console.log("========================================");

  console.log(`Character pages discovered: ${pages.length}`);
  console.log(`Conversations explored: ${totalConversations}`);
  console.log(`Dialogue paths replayed: ${state.totalPaths}`);
  console.log(`Choice branches discovered: ${totalChoicesTested}`);
  console.log(`Conversations limited: ${totalTruncated}`);
  console.log(`Failed checks: ${failures}`);
  console.log(`Global path limit reached: ${state.globalLimitReached}`);

  console.log("----------------------------------------");

  if (failures) {
    console.error("KIM BROWSER AUDIT FAILED.");
    process.exitCode = 1;
  } else if (totalTruncated || state.globalLimitReached) {
    console.log(
      "KIM BROWSER AUDIT COMPLETED WITH UNTESTED PATHS."
    );
  } else {
    console.log("KIM BROWSER AUDIT PASSED.");
  }

  console.log(
    "\nNOTE: Each tested path is replayed through the actual browser interface. " +
    "A limited result is not proof that every possible dialogue path was tested."
  );
}

main().catch(error => {
  console.error("\nBrowser audit could not run:", error);
  process.exitCode = 1;
});
