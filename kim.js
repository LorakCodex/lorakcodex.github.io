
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
      return "[English localisation unavailable for this source entry]";
    }

    return "";
  };

  function hasMissingTranslation(node, dict) {
    const type = shortType(node);

    if (type !== "DialogueNode" && type !== "PlayerChoiceDialogueNode") {
      return false;
    }

    const key = node.LocTag || node.Content;

    if (!key || !String(key).startsWith("/Lotus/Language/")) {
      return false;
    }

    return !Object.prototype.hasOwnProperty.call(dict, key);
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

  // Checks every node reachable from every conversation start.
  function auditDialogue(nodes, starts, byId, dict) {
    const reachable = new Set();
    const missingReferences = [];
    const missingTranslations = [];
    const unknownTypes = [];
    const incoming = new Map();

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
        unknownTypes.push({
          id: node.Id,
          type
        });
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
        } else {
          incoming.set(
            branch.id,
            (incoming.get(branch.id) || 0) + 1
          );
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
      unknownTypes,
      incoming
    };
  }

  function renderGraph(start, byId, dict, characterName) {
    const rendered = new Set();
    const path = new Set();

    function renderNode(id) {
      const node = byId.get(id);

      if (!node) {
        return `<div class="system-note">Missing node reference: ${esc(id)}</div>`;
      }

      const type = shortType(node);
      const anchor = `node-${id}`;

      if (path.has(id)) {
        return `<div class="system-note">Circular reference <a class="shared-link" href="#${anchor}">#${esc(id)}</a></div>`;
      }

      if (rendered.has(id)) {
        return `<div class="system-note">Shared continuation: <a class="shared-link" href="#${anchor}">continue at message #${esc(id)}</a></div>`;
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
              <details open>
                <summary>Available responses / paths (${branches.length})</summary>
                <div class="choice-body">
                  ${branches.map(b => renderNode(b.id)).join("")}
                </div>
              </details>
            </div>
          `;
        }

      } else if (type === "PlayerChoiceDialogueNode") {
        const choice = decode(node, dict);

        html = `
          <details class="choice" id="${anchor}" open>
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
          <details class="condition" id="${anchor}" open>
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

  // Shows every source node that cannot be reached from a conversation start.
  function renderUnlinkedNode(node, dict, characterName) {
    const type = shortType(node);
    const branches = getBranches(node);
    const isDialogue =
      type === "DialogueNode" ||
      type === "PlayerChoiceDialogueNode";

    const content = isDialogue
      ? decode(node, dict)
      : node.Content || "";

    const speaker = type === "PlayerChoiceDialogueNode"
      ? "You"
      : inferSpeaker(node, characterName);

    return `
      <details class="conversation unlinked-entry">
        <summary>
          Source node #${esc(node.Id)} — ${esc(type)}
        </summary>
        <div class="conversation-body">
          ${isDialogue ? `
            <div class="message">
              <span class="speaker">${esc(speaker)}</span>
              ${esc(content)}
            </div>
          ` : `
            <div class="system-note">
              ${esc(content || "No dialogue text attached to this node.")}
            </div>
          `}

          ${hasMissingTranslation(node, dict) ? `
            <div class="audit-warning">
              Missing English translation: ${esc(node.LocTag || node.Content)}
            </div>
          ` : ""}

          <div class="system-note">
            Outgoing connections:
            ${branches.length
              ? branches.map(b => `#${esc(b.id)}`).join(", ")
              : "None"}
          </div>
        </div>
      </details>
    `;
  }

  function renderAudit(audit) {
    const hasWarnings =
      audit.unlinked.length ||
      audit.missingReferences.length ||
      audit.missingTranslations.length ||
      audit.unknownTypes.length;

    return `
      <section class="kim-audit">
        <h2 class="section-title">Dialogue Completeness Audit</h2>

        <p class="audit-intro">
          Automatic checks against the source dialogue data.
          These results describe the data currently loaded from the source.
        </p>

        <div class="audit-grid">
          <div class="audit-stat">
            <strong>${audit.total.toLocaleString()}</strong>
            <span>Source nodes</span>
          </div>

          <div class="audit-stat">
            <strong>${audit.reachable.toLocaleString()}</strong>
            <span>Reachable nodes</span>
          </div>

          <div class="audit-stat">
            <strong>${audit.unlinked.length.toLocaleString()}</strong>
            <span>Unlinked nodes</span>
          </div>

          <div class="audit-stat">
            <strong>${audit.missingTranslations.length.toLocaleString()}</strong>
            <span>Missing translations</span>
          </div>

          <div class="audit-stat">
            <strong>${audit.missingReferences.length.toLocaleString()}</strong>
            <span>Broken references</span>
          </div>

          <div class="audit-stat">
            <strong>${audit.unknownTypes.length.toLocaleString()}</strong>
            <span>Unrecognised node types</span>
          </div>
        </div>

        <p class="${hasWarnings ? "audit-warning" : "audit-success"}">
          ${hasWarnings
            ? "The audit found entries that need attention. See the details below."
            : "No issues were detected by these checks."}
        </p>

        ${audit.missingTranslations.length ? `
          <details class="audit-details">
            <summary>Missing English translations (${audit.missingTranslations.length})</summary>
            ${audit.missingTranslations.map(item => `
              <div class="audit-item">
                Node #${esc(item.id)}<br>
                <code>${esc(item.tag)}</code>
              </div>
            `).join("")}
          </details>
        ` : ""}

        ${audit.missingReferences.length ? `
          <details class="audit-details">
            <summary>Broken node references (${audit.missingReferences.length})</summary>
            ${audit.missingReferences.map(item => `
              <div class="audit-item">
                Node #${esc(item.from)} points to missing node #${esc(item.to)}
              </div>
            `).join("")}
          </details>
        ` : ""}

        ${audit.unknownTypes.length ? `
          <details class="audit-details">
            <summary>Unrecognised node types (${audit.unknownTypes.length})</summary>
            ${audit.unknownTypes.map(item => `
              <div class="audit-item">
                Node #${esc(item.id)} — ${esc(item.type)}
              </div>
            `).join("")}
          </details>
        ` : ""}

        <p class="audit-disclaimer">
          This audit checks graph connectivity, localisation keys and node types.
          It cannot prove that the upstream source contains every dialogue line
          present in the game.
        </p>
      </section>
    `;
  }

  async function loadCharacterPage() {
    const host = document.querySelector("[data-kim-file]");
    if (!host) return;

    const file = host.dataset.kimFile;
    const characterName = host.dataset.kimName || "KIM";
    const status = document.getElementById("kim-status");
    const list = document.getElementById("kim-conversations");

    if (!status || !list) return;

    try {
      status.textContent = "Loading English KIM dialogue data from the source archive…";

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
            `Could not connect to the KIM source while requesting ${label}. This may be a network or cross-origin access problem. Source: ${url}`
          );

          error.cause = cause;
          throw error;
        }

        if (!response.ok) {
          throw new Error(`${label} request failed (HTTP ${response.status}). Source: ${url}`);
        }

        try {
          return await response.json();
        } catch (cause) {
          const error = new Error(
            `${label} was reached, but its response was not valid JSON. Source: ${url}`
          );

          error.cause = cause;
          throw error;
        }
      };

      const [nodes, dict] = await Promise.all([
        fetchJson(dataUrl, "Character dialogue data"),
        fetchJson(DICT_URL, "English localisation dictionary")
      ]);

      if (!Array.isArray(nodes)) {
        throw new Error(`Character dialogue data has an unexpected format. Source: ${dataUrl}`);
      }

      if (!dict || typeof dict !== "object" || Array.isArray(dict)) {
        throw new Error(`English localisation dictionary has an unexpected format. Source: ${DICT_URL}`);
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
        throw new Error("No conversation starting points were found in this data file.");
      }

      // Run the completeness audit before displaying the conversations.
      const audit = auditDialogue(nodes, starts, byId, dict);

      // Group conversations by chemistry rank.
      const grouped = new Map();

      for (const start of starts) {
        const label = rankLabel(start.Content);

        if (!grouped.has(label)) {
          grouped.set(label, []);
        }

        grouped.get(label).push(start);
      }

      // Sort ranks numerically, with special conversations last.
      const sortedGroups = [...grouped.entries()].sort(([a], [b]) => {
        const rankA = Number(a.match(/\d+/)?.[0] || Infinity);
        const rankB = Number(b.match(/\d+/)?.[0] || Infinity);

        return rankA - rankB;
      });

      const conversationHTML = sortedGroups.map(([group, conversations]) => `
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

      const unlinkedHTML = audit.unlinked.length ? `
        <section class="unlinked-section">
          <h2 class="section-title">Unlinked Source Dialogue</h2>

          <p class="audit-intro">
            These source entries are not reachable from the normal conversation
            starting points. They are shown separately so they are not silently
            excluded from the archive.
          </p>

          ${audit.unlinked.map(node =>
            renderUnlinkedNode(node, dict, characterName)
          ).join("")}
        </section>
      ` : "";

      const birthday =
        metadata?.Events?.filter(event => event.Tag === "Birthday").length || 0;

      status.textContent =
        `${starts.length} conversation starting points loaded · ` +
        `${nodes.length.toLocaleString()} dialogue graph nodes` +
        `${birthday ? ` · ${birthday} birthday event record(s)` : ""}.`;

      list.innerHTML =
        renderAudit(audit) +
        conversationHTML +
        unlinkedHTML;

    } catch (error) {
      status.textContent = `KIM could not load: ${error.message}`;

      list.innerHTML = `
        <div class="empty">
          The dialogue has not been displayed. The message above identifies
          which source request failed. No dialogue has been removed or replaced.
        </div>
      `;
    }
  }

  document.addEventListener("DOMContentLoaded", loadCharacterPage);
})();
