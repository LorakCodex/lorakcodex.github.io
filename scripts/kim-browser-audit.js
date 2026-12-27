
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = process.cwd();
const KIM_DIR = path.join(ROOT, "kim");
const BASE_URL = "http://127.0.0.1:4173";
const LOAD_TIMEOUT = 90000;

const ARTHUR_TEST = {
  conversation: "ArthurRank1Convo1",
  selected: "What made you want to become a soldier?",
  alternatives: [
    "What was it like growing up, you and Eleanor?",
    "Tell me about yourself."
  ]
};

function normalise(value) {
  return String(value || "")
    .replace(/^•\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function waitForCharacterPage(page) {
  await page.waitForFunction(() => {
    const status = document.querySelector("#kim-status");

    if (!status) return false;

    const message = status.textContent.trim();

    return message.length > 0 &&
      !/^Loading conversations/i.test(message);
  }, null, { timeout: LOAD_TIMEOUT });
}

async function testArthurChoice(browser) {
  console.log("\nTesting Arthur's interactive dialogue choice...");

  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }
  });

  const errors = [];

  page.on("pageerror", error => {
    errors.push(error.message);
  });

  try {
    const response = await page.goto(
      `${BASE_URL}/kim/arthur.html`,
      {
        waitUntil: "domcontentloaded",
        timeout: LOAD_TIMEOUT
      }
    );

    if (!response || !response.ok()) {
      throw new Error("Arthur's page did not load successfully.");
    }

    await waitForCharacterPage(page);

    const conversation = page.locator("details.conversation").filter({
      has: page.locator(":scope > summary", {
        hasText: ARTHUR_TEST.conversation
      })
    });

    const conversationCount = await conversation.count();

    if (conversationCount !== 1) {
      throw new Error(
        `Expected one ${ARTHUR_TEST.conversation} conversation, found ${conversationCount}.`
      );
    }

    await conversation.locator(":scope > summary").click();

    const selectedChoice = conversation
      .locator(".conversation-choices button.choice")
      .filter({ hasText: ARTHUR_TEST.selected });

    if (await selectedChoice.count() !== 1) {
      throw new Error(
        "The soldier question was not displayed exactly once as a selectable response."
      );
    }

    await selectedChoice.click();

    await page.waitForFunction(
      expected => {
        const normaliseText = value => String(value || "")
          .replace(/^•\s*/, "")
          .replace(/\s+/g, " ")
          .trim();

        const item = [...document.querySelectorAll(
          "details.conversation"
        )].find(element =>
          element.querySelector(":scope > summary")
            ?.textContent.trim() === "ArthurRank1Convo1"
        );

        if (!item) return false;

        return [...item.querySelectorAll(
          ".conversation-history .message"
        )].some(message => {
          const speaker = message.querySelector(".speaker");
          const text = message.querySelector(".message-text");

          return speaker?.textContent.trim() === "You" &&
            normaliseText(text?.textContent) === expected;
        });
      },
      ARTHUR_TEST.selected,
      { timeout: LOAD_TIMEOUT }
    );

    const result = await conversation.evaluate(element => {
      const normaliseText = value => String(value || "")
        .replace(/^•\s*/, "")
        .replace(/\s+/g, " ")
        .trim();

      const messages = [
        ...element.querySelectorAll(
          ".conversation-history .message"
        )
      ];

      const playerMessages = messages.map(message => ({
        speaker: message.querySelector(".speaker")
          ?.textContent.trim() || "",
        text: normaliseText(
          message.querySelector(".message-text")?.textContent
        )
      })).filter(message => message.speaker === "You");

      const remainingChoices = [
        ...element.querySelectorAll(
          ".conversation-choices button.choice"
        )
      ].map(button => normaliseText(button.textContent));

      return {
        playerMessages,
        remainingChoices
      };
    });

    const selectedCount = result.playerMessages.filter(
      message => message.text === ARTHUR_TEST.selected
    ).length;

    if (selectedCount !== 1) {
      throw new Error(
        `The selected player response appeared ${selectedCount} times instead of once.`
      );
    }

    for (const alternative of ARTHUR_TEST.alternatives) {
      if (result.remainingChoices.includes(alternative)) {
        throw new Error(
          `Unselected response remained visible: ${alternative}`
        );
      }
    }

    if (errors.length) {
      throw new Error(errors.join("; "));
    }

    console.log("  PASS: Correct conversation opened");
    console.log("  PASS: Soldier question was selectable");
    console.log("  PASS: Selected player response appeared exactly once");
    console.log("  PASS: Unselected sibling responses disappeared");
    console.log("  PASS: No browser JavaScript errors");

  } finally {
    await page.close();
  }
}

async function main() {
  if (!fs.existsSync(KIM_DIR)) {
    throw new Error("The kim folder could not be found.");
  }

  const pages = fs.readdirSync(KIM_DIR)
    .filter(file => file.endsWith(".html"))
    .sort();

  if (!pages.length) {
    throw new Error("No KIM character pages were found.");
  }

  const browser = await chromium.launch({
    headless: true
  });

  let failures = 0;

  try {
    for (const file of pages) {
      const characterPage = await browser.newPage({
        viewport: { width: 390, height: 844 }
      });

      const errors = [];

      characterPage.on("pageerror", error => {
        errors.push(error.message);
      });

      console.log(`\nChecking ${file}...`);

      try {
        const response = await characterPage.goto(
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

        await waitForCharacterPage(characterPage);

        const results = await characterPage.evaluate(() => {
          const status = document.querySelector("#kim-status");
          const list = document.querySelector("#kim-conversations");

          return {
            status: status?.textContent.trim() || "",
            conversations:
              list?.querySelectorAll(".conversation").length || 0,
            messages:
              list?.querySelectorAll(".message").length || 0,
            choices:
              list?.querySelectorAll(".choice").length || 0,
            conditions:
              list?.querySelectorAll(".condition").length || 0,
            systemNotes:
              list?.querySelectorAll(".system-note").length || 0,
            horizontalOverflow:
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth
          };
        });

        console.log(`  STATUS: ${results.status}`);

        if (/^KIM could not load:/i.test(results.status)) {
          throw new Error(results.status);
        }

        if (!results.conversations) {
          throw new Error("No conversations were displayed.");
        }

        if (!results.messages) {
          throw new Error("No dialogue messages were displayed.");
        }

        if (results.horizontalOverflow) {
          throw new Error(
            "The page has horizontal overflow on mobile."
          );
        }

        if (errors.length) {
          throw new Error(errors.join("; "));
        }

        console.log("  PASS: Page loaded");
        console.log(
          `  PASS: ${results.conversations} conversations displayed`
        );
        console.log(
          `  PASS: ${results.messages} dialogue messages displayed`
        );
        console.log(`  INFO: ${results.choices} player choices`);
        console.log(
          `  INFO: ${results.conditions} conditional sections`
        );
        console.log(`  INFO: ${results.systemNotes} system notes`);
        console.log("  PASS: No mobile horizontal overflow");

      } catch (error) {
        failures++;
        console.error(`  FAIL: ${error.message}`);

      } finally {
        await characterPage.close();
      }
    }

    try {
      await testArthurChoice(browser);
    } catch (error) {
      failures++;
      console.error(
        `  FAIL: Arthur interaction test: ${error.message}`
      );
    }

  } finally {
    await browser.close();
  }

  console.log("\n========== BROWSER AUDIT SUMMARY ==========");
  console.log(`Character pages checked: ${pages.length}`);
  console.log("Arthur interactive choice test: completed");
  console.log(`Failed checks: ${failures}`);
  console.log("===========================================");

  if (failures) {
    console.error("\nKIM BROWSER AUDIT FAILED.");
    process.exitCode = 1;
  } else {
    console.log("\nKIM BROWSER AUDIT PASSED.");
  }
}

main().catch(error => {
  console.error("\nBrowser audit could not run:", error);
  process.exitCode = 1;
});
