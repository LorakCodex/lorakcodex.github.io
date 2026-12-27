
(() => {
  "use strict";

  const DATA_ROOT = "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";
  const DICT_URL = `${DATA_ROOT}/dicts/en.json`;
  const META_ROOT = `${DATA_ROOT}/metadata`;

  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));

  const shortType = node => (node.type || "").split("/").pop();

  const decode = (node, dict) => {
    if (node?.LocTag && Object.prototype.hasOwnProperty.call(dict, node.LocTag)) {
      return dict[node.LocTag];
    }

    if (node?.Content && Object.prototype.hasOwnProperty.call(dict, node.Content)) {
      return dict[node.Content];
    }

    if (node?.Content && !String(node.Content).startsWith("/Lotus/Language/")) {
      return node.Content;
    }

    if (node?.LocTag || node?.Content) {
      return "[English localisation unavailable]";
    }

    return "";
  };

  function hasMissingTranslation(node, dict) {
    const type = shortType(node);

    if (type !== "DialogueNode" && type !== "PlayerChoiceDialogueNode") {
      return false;
    }

    const key = node.LocTag || node.Content;

    return Boolean(
      key &&
      String(key).startsWith("/Lotus/Language/") &&
      !Object.prototype.hasOwnProperty.call(dict, key)
    );
  }

  function getBranches(node) {
    if (Array.isArray(node.Outputs) && node.Outputs.length) {
      return node.Outputs.flatMap((out, i) =>
        (out.Outgoing || []).map(id => ({
          id,
          label: out.Expression || `Path ${i + 1}`
        }))
      );
    }

    if (Array.isArray(node.TrueNodes) || Array.isArray(node.FalseNodes)) {
      return [
        ...(node.TrueNodes || []).map(id => ({
          id,
          label: "Condition is true"
        })),
        ...(node.FalseNodes || []).map(id => ({
          id,
          label: "Condition is false"
        }))
      ];
    }

    return (node.Outgoing || []).map(id => ({
      id,
      label: ""
    }));
  }

  function inferSpeaker(node, fallback) {
    const tag = node?.LocTag || "";
    const match = tag.match(/(?:Txt|Message)([A-Za-z]+)_/);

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

  function rankLabel(id) {
    const match = String(id).match(/Rank(\d+)/i);

    return match
      ? `Chemistry Rank ${match[1]}`
      : "Special / other conversation";
  }

  function conversationNumber(start) {
    const content = String(start.Content || "");
    const match = content.match(/Convo(\d+)/i);

    return match ? Number(match[1]) : Infinity;
  }

  function auditDialogue(nodes, starts, byId, dict) {
    const reachable = new Set();
    const missingReferences = [];
    const missingTranslations = [];
    const unknownTypes = [];

    const handledTypes = new Set([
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

    for (const node of nodes) {
      const type = shortType(node);

      if (!handledTypes.has(type) && !type.startsWith("Check")) {
        unknownTypes.push({ id: node.Id, type });
      }

      if (hasMissingTranslation(node, dict)) {
        missingTranslations.push({
          id: node.Id,
          tag: node.LocTag || node.Content
        });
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

    const unlinked = nodes.filter(node => !reachable.has(node.Id));

    return {
      total: nodes.length,
      reachable: reachable.size,
      unlinked,
      missingReferences,
      missingTranslations,
      unknownTypes
    };
  }

  function reportAudit(audit, characterName) {
    const summary = {
      "Source nodes": audit.total,
      "Reachable nodes": audit.reachable,
      "Unlinked nodes": audit.unlinked.length,
      "Missing English translations": audit.missingTranslations.length,
      "Broken references": audit.missingReferences.length,
      "Unrecognised node types": audit.unknownTypes.length
    };

    console.groupCollapsed(
      `[KIM audit] ${characterName}: ${audit.unlinked.length + audit.missingTranslations.length + audit.missingReferences.length + audit.unknownTypes.length} issue(s)`
    );

    console.table(summary);

    if (audit.unlinked.length) {
      console.warn("Unlinked source nodes:", audit.unlinked);
    }

    if (audit.missingTranslations.length) {
      console.warn("Missing English translations:", audit.missingTranslations);
    }

    if (audit.missingReferences.length) {
      console.error("Broken node references:", audit.missingReferences);
    }

    if (audit.unknownTypes.length) {
      console.warn("Unrecognised node types:", audit.unknownTypes);
    }

    console.info(
      "This audit checks the loaded source data. It cannot prove that the upstream source contains every dialogue line present in the game."
    );

    console.groupEnd();
  }

  function renderGraph(start, byId, dict, characterName) {
    const rendered = new Set();
    const path = new Set();

    function renderNode(id) {
      const node = byId.get(id);

      if (!node) {
        return `<div class="system-note">A source connection could not be displayed.</div>`;
      }

      const type = shortType(node);
      const anchor = `node-${start.Id}-${id}`;

      if (path.has(id)) {
        return `<div class="system-note">Circular dialogue reference.</div>`;
      }

      if (rendered.has(id)) {
        return `<div class="system-note">Shared dialogue: <a class="shared-dialogue-link" href="#${anchor}">jump to the continuation</a>.</div>`;
      }

      rendered.add(id);
      path.add(id);

      const branches = getBranches(node);
      let html = "";

      if (type === "EndDialogueNode") {
        html = `<div class="system-note" id="${anchor}">End of conversation</div>`;

      } else if (type === "StartDialogueNode") {
        html = `<div id="${anchor}">${branches.map(b => renderNode(b.id)).join("")}</div>`;

      } else if (type === "DialogueNode") {
        const message = decode(node, dict);
        const speaker = inferSpeaker(node, characterName);

        html = `
          <div class="message" id="${anchor}">
            <span class="speaker">${esc(speaker)}</span>
            ${esc(message)}
          </div>
        `;

        if (branches.length === 1) {
          html += renderNode(branches[0].id);
        } else if (branches.length > 1) {
          html += `
            <div class="condition">
              <details>
                <summary>Alternative dialogue paths (${branches.length})</summary>
                <div class="choice-body">
                  ${branches.map(b => `
                    <div class="system-note">${esc(b.label || "Alternative path")}</div>
                    ${renderNode(b.id)}
                  `).join("")}
                </div>
              </details>
            </div>
          `;
        }

      } else if (type === "PlayerChoiceDialogueNode") {
        const choice = decode(node, dict);

        html = `
          <details class="choice" id="${anchor}">
            <summary>
              <span class="speaker">You</span>
              ${esc(choice || "[Player response]")}
            </summary>
            <div class="choice-body">
              ${branches.map(b => renderNode(b.id)).join("")}
            </div>
          </details>
        `;

      } else if (type === "ChemistryDialogueNode") {
        const delta = Number(node.ChemistryDelta || 0);

        html = `
          <div class="system-note" id="${anchor}">
            Chemistry change: ${delta > 0 ? "+" : ""}${delta}
          </div>
          ${branches.map(b => renderNode(b.id)).join("")}
        `;

      } else if (type.startsWith("Check")) {
        const label = node.Content || type.replace("DialogueNode", "");

        html = `
          <details class="condition" id="${anchor}">
            <summary>Conditional dialogue: ${esc(label)}</summary>
            <div class="choice-body">
              ${branches.map(b => `
                <div class="system-note">${esc(b.label || "Conditional path")}</div>
                ${renderNode(b.id)}
              `).join("")}
            </div>
          </details>
        `;

      } else if (type === "ScriptDialogueNode") {
        const fn = node.Script?.Function || "script condition";

        html = `
          <div class="system-note" id="${anchor}">
            Game script condition: ${esc(fn)}
          </div>
          ${branches.map(b => renderNode(b.id)).join("")}
        `;

      } else {
        const note = type.replace("DialogueNode", "") +
          (node.Content ? `: ${node.Content}` : "");

        html = `
          <div class="system-note" id="${anchor}">
            ${esc(note)}
          </div>
          ${branches.map(b => renderNode(b.id)).join("")}
        `;
      }

      path.delete(id);
      return html;
    }

    return renderNode(start.Id);
  }

  async function loadCharacterPage() {
    const host = document.querySelector("[data-kim-file]");
    if (!host) return;

    const file = host.dataset.kimFile;
    const characterName = host.dataset.kimName || "KIM";
    const status = document.getElementById("kim-status");
    const list = document.getElementById("kim-conversations");

    if (!status || !list) return;

    if (list.dataset.sharedDialogueHandler !== "true") {
      list.addEventListener("click", event => {
        const clicked = event.target instanceof Element
          ? event.target.closest("a.shared-dialogue-link")
          : null;

        if (!clicked || !list.contains(clicked)) return;

        const targetId = clicked.getAttribute("href")?.slice(1);
        const target = targetId ? document.getElementById(targetId) : null;

        if (!target || !list.contains(target)) return;

        event.preventDefault();

        // Find every collapsed section needed to reveal the destination.
        const ancestors = new Set();
        let current = target;

        while (current && current !== list) {
          if (current.tagName === "DETAILS") {
            ancestors.add(current);
          }

          current = current.parentElement;
        }

        // Collapse unrelated sections to keep the dialogue compact.
        list.querySelectorAll("details").forEach(details => {
          if (!ancestors.has(details)) {
            details.open = false;
          }
        });

        // Open only the sections containing the destination.
        ancestors.forEach(details => {
          details.open = true;
        });

        target.scrollIntoView({
          behavior: "smooth",
          block: "center"
        });
      });

      list.dataset.sharedDialogueHandler = "true";
    }

    try {
      status.textContent = "Loading conversations…";

      const dataUrl = `${DATA_ROOT}/data/${file}Dialogue_rom.dialogue.json`;

      const fetchJson = async (url, label) => {
        let response;

        try {
          response = await fetch(url, {
            mode: "cors",
            credentials: "omit",
            cache: "default"
          });
        } catch (cause) {
          const error = new Error(
            `Could not connect to the KIM source while requesting ${label}.`
          );
          error.cause = cause;
          throw error;
        }

        if (!response.ok) {
          throw new Error(`${label} request failed (HTTP ${response.status}).`);
        }

        try {
          return await response.json();
        } catch (cause) {
          const error = new Error(`${label} returned invalid JSON.`);
          error.cause = cause;
          throw error;
        }
      };

      const [nodes, dict] = await Promise.all([
        fetchJson(dataUrl, "Character dialogue data"),
        fetchJson(DICT_URL, "English localisation dictionary")
      ]);

      if (!Array.isArray(nodes)) {
        throw new Error("Character dialogue data has an unexpected format.");
      }

      if (!dict || typeof dict !== "object" || Array.isArray(dict)) {
        throw new Error("English localisation dictionary has an unexpected format.");
      }

      let metadata = null;

      try {
        metadata = await fetchJson(
          `${META_ROOT}/${file}Dialogue_rom.dialogue.json`,
          "Optional conversation metadata"
        );
      } catch (_) {
        metadata = null;
      }

      const byId = new Map(nodes.map(node => [node.Id, node]));

      const starts = nodes.filter(
        node => shortType(node) === "StartDialogueNode"
      );

      if (!starts.length) {
        throw new Error("No conversation starting points were found.");
      }

      const audit = auditDialogue(nodes, starts, byId, dict);
      reportAudit(audit, characterName);

      const grouped = new Map();

      for (const start of starts) {
        const label = rankLabel(start.Content);

        if (!grouped.has(label)) {
          grouped.set(label, []);
        }

        grouped.get(label).push(start);
      }

      const sortedGroups = [...grouped.entries()].sort(([a], [b]) => {
        const rankA = Number(a.match(/\d+/)?.[0] || Infinity);
        const rankB = Number(b.match(/\d+/)?.[0] || Infinity);

        return rankA - rankB;
      });

      for (const [, conversations] of sortedGroups) {
        conversations.sort((a, b) => {
          const numberDifference =
            conversationNumber(a) - conversationNumber(b);

          if (numberDifference !== 0) {
            return numberDifference;
          }

          return Number(a.Id) - Number(b.Id);
        });
      }

      list.innerHTML = sortedGroups.map(([group, conversations]) => `
        <h2 class="section-title">${esc(group)}</h2>

        ${conversations.map((start, index) => `
          <details class="conversation">
            <summary>
              ${esc(start.Content || `Conversation ${index + 1}`)}
            </summary>

            <div class="conversation-body">
              ${renderGraph(start, byId, dict, characterName)}
            </div>
          </details>
        `).join("")}
      `).join("");

      const birthday =
        metadata?.Events?.filter(event => event.Tag === "Birthday").length || 0;

      status.textContent =
        `${starts.length} conversations available` +
        `${birthday ? ` · ${birthday} birthday event record(s)` : ""}.`;

    } catch (error) {
      status.textContent = `KIM could not load: ${error.message}`;

      list.innerHTML = `
        <div class="empty">
          The dialogue could not be loaded. Please try again later.
        </div>
      `;

      console.error("[KIM] Loading error:", error);
    }
  }

  document.addEventListener("DOMContentLoaded", loadCharacterPage);
})();
