
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = process.cwd();
const KIM_DIR = path.join(ROOT, "kim");
const BASE_URL = "http://127.0.0.1:4173";
const LOAD_TIMEOUT = 90000;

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

  const browser = await chromium.launch({ headless: true });

  let failures = 0;

  try {
    for (const file of pages) {
      const characterPage = await browser.newPage({
        viewport: {
          width: 390,
          height: 844
        }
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
          throw new Error("Character page did not load successfully.");
        }

        await characterPage.waitForFunction(
          () => {
            const status = document.querySelector("#kim-status");

            if (!status) return false;

            const message = status.textContent.trim();

            return message.length > 0 &&
              !/^Loading conversations/i.test(message);
          },
          null,
          { timeout: LOAD_TIMEOUT }
        );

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
          throw new Error("The page has horizontal overflow on mobile.");
        }

        if (errors.length) {
          throw new Error(errors.join("; "));
        }

        console.log("  PASS: Page loaded");
        console.log(`  PASS: ${results.conversations} conversations displayed`);
        console.log(`  PASS: ${results.messages} dialogue messages displayed`);
        console.log(`  INFO: ${results.choices} player choices`);
        console.log(`  INFO: ${results.conditions} conditional sections`);
        console.log(`  INFO: ${results.systemNotes} system notes`);
        console.log("  PASS: No mobile horizontal overflow");

      } catch (error) {
        failures++;
        console.error(`  FAIL: ${error.message}`);

      } finally {
        await characterPage.close();
      }
    }

  } finally {
    await browser.close();
  }

  console.log("\n========== BROWSER AUDIT SUMMARY ==========");
  console.log(`Character pages checked: ${pages.length}`);
  console.log(`Failed pages: ${failures}`);
  console.log("===========================================");

  if (failures) {
    console.error("\nKIM BROWSER AUDIT FAILED.");
    process.exitCode = 1;
  } else {
    console.log("\nKIM BROWSER DISPLAY CHECKS PASSED.");
  }
}

main().catch(error => {
  console.error("\nBrowser audit could not run:", error);
  process.exitCode = 1;
});
