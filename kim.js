(() => {
  "use strict";

  const DATA_ROOT =
    "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";

  const DICT_URL = `${DATA_ROOT}/dicts/en.json`;
  const META_ROOT = `${DATA_ROOT}/metadata`;
  const MAX_STEPS = 10000;

  /*
   * All 13 KIM characters.
   * These are the source filenames used by the individual pages.
   */
  const CHARACTERS = [
    { name: "Aoi", file: "Aoi" },
    { name: "Arthur", file: "Arthur" },
    { name: "Amir", file: "Jabir" },
    { name: "Eleanor", file: "Eleanor" },
    { name: "Flare", file: "Flare" },
    { name: "Kaya", file: "Kaya" },
    { name: "Lettie", file: "Lettie" },
    { name: "Lyon", file: "Lyon" },
    { name: "Marie", file: "Marie" },
    { name: "Minerva & Velimir", file: "MinervaVelemir" },
    { name: "Quincy", file: "Quincy" },
    { name: "Roathe", file: "Roathe" },
    { name: "Loid", file: "Loid" }
  ];

  const TYPE = {
    START: "StartDialogueNode",
    END: "EndDialogueNode",
    DIALOGUE: "DialogueNode",
    PLAYER: "PlayerChoiceDialogueNode",
    CHEMISTRY: "ChemistryDialogueNode",
    CHECK_BOOLEAN: "CheckBooleanDialogueNode",
    CHECK_SCRIPT: "CheckBooleanScriptDialogueNode",
    CHECK_MULTI: "CheckMultiBooleanDialogueNode",
    CHECK_COUNTER: "CheckCounterDialogueNode",
    SET_BOOLEAN: "SetBooleanDialogueNode",
    RESET_BOOLEAN: "ResetBooleanDialogueNode",
    SPECIAL: "SpecialCompletionDialogueNode",
    INC_COUNTER: "IncCounterDialogueNode",
    SCRIPT: "ScriptDialogueNode"
  };

  const KNOWN_TYPES = new Set(Object.values(TYPE));

  const CONDITION_TYPES = new Set([
    TYPE.CHECK_BOOLEAN,
    TYPE.CHECK_SCRIPT,
    TYPE.CHECK_MULTI,
    TYPE.CHECK_COUNTER
  ]);

  const shortType = node =>
    String(node?.type || "").split("/").pop();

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
      if (
        key &&
        !String(key).startsWith("/Lotus/Language/")
      ) {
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

  function createElement(tag, className, text) {
    const element = document.createElement(tag);

    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;

    return element;
  }

  function addMessage(
    history,
    speaker,
    text,
    className = "",
    nodeId = null
  ) {
    const message = createElement(
      "div",
      `message ${className}`.trim()
    );

    if (nodeId !== null && nodeId !== undefined) {
      message.dataset.kimNodeId = String(nodeId);
    }

    const name = createElement("span", "speaker", speaker);
    message.appendChild(name);

    const content = createElement("div", "message-text");

    // Preserve the existing empty-message rendering.
    content.textContent = text || "\u200b";

    message.appendChild(content);
    history.appendChild(message);

    return message;
  }

  function addSystemNote(history, text) {
    history.appendChild(
      createElement("div", "system-note", text)
    );
  }

  /*
   * Source branch priority:
   * 1. Non-empty Outputs.
   * 2. TrueNodes and FalseNodes.
   * 3. Empty branches are not offered as choices.
   */
  function getNodeBranches(node) {
    let branches = [];

    if (
      Array.isArray(node.Outputs) &&
      node.Outputs.length
    ) {
      branches = node.Outputs.map((output, index) => ({
        label: output.Expression || `Path ${index + 1}`,
        ids: Array.isArray(output.Outgoing)
          ? output.Outgoing
          : [],
        kind: "output"
      }));
    } else if (
      Array.isArray(node.TrueNodes) ||
      Array.isArray(node.FalseNodes)
    ) {
      branches = [
        {
          label: "Condition is true",
          ids: Array.isArray(node.TrueNodes)
            ? node.TrueNodes
            : [],
          kind: "true"
        },
        {
          label: "Condition is false",
          ids: Array.isArray(node.FalseNodes)
            ? node.FalseNodes
            : [],
          kind: "false"
        }
      ];
    }

    return branches.filter(branch => branch.ids.length > 0);
  }

  function getOutgoing(node) {
    return Array.isArray(node?.Outgoing)
      ? node.Outgoing
      : [];
  }

  function rankLabel(id) {
    const match = String(id || "").match(/Rank(\d+)/i);

    return match
      ? `Chemistry Rank ${match[1]}`
      : "Special / other conversation";
  }

  function conversationNumber(start) {
    const match = String(start.Content || "")
      .match(/Convo(\d+)/i);

    return match ? Number(match[1]) : Infinity;
  }

  /*
   * Existing conversation renderer.
   */
  function buildConversation(
    start,
    byId,
    dictionary,
    characterName
  ) {
    const conversation = createElement(
      "div",
      "conversation-body"
    );

    const history = createElement(
      "div",
      "conversation-history"
    );

    const choices = createElement(
      "div",
      "conversation-choices"
    );

    conversation.append(history, choices);

    conversation.dataset.kimStartNodeId =
      String(start.Id);

    let chemistry = 0;
    let steps = 0;
    let finished = false;
    let busy = false;

    function clearChoices() {
      choices.replaceChildren();
    }

    function showChoice(label, callback, metadata = {}) {
      const button = createElement(
        "button",
        "choice",
        `• ${label}`
      );

      button.type = "button";

      button.dataset.kimChoiceKind =
        metadata.kind || "unknown";

      if (
        metadata.sourceId !== undefined &&
        metadata.sourceId !== null
      ) {
        button.dataset.kimChoiceSourceId =
          String(metadata.sourceId);
      }

      if (Array.isArray(metadata.targets)) {
        button.dataset.kimChoiceTargets =
          JSON.stringify(metadata.targets.map(String));
      }

      button.addEventListener("click", () => {
        if (busy || finished) return;

        busy = true;
        clearChoices();

        try {
          callback();
        } catch (error) {
          addSystemNote(
            history,
            `This conversation path could not continue: ${error.message}`
          );

          finished = true;
        } finally {
          busy = false;
        }
      });

      choices.appendChild(button);
    }

    function showChoices(branches, sourceNodeId = null) {
      clearChoices();

      for (const branch of branches) {
        showChoice(
          branch.label,
          () => follow(branch.ids),
          {
            kind: branch.kind || "branch",
            sourceId: sourceNodeId,
            targets: branch.ids
          }
        );
      }

      if (!branches.length) {
        finished = true;

        addSystemNote(
          history,
          "No further conversation paths are available."
        );
      }
    }

    function follow(ids) {
      let queue = [...ids];
      const visitedThisRun = new Set();

      while (queue.length && !finished) {
        if (++steps > MAX_STEPS) {
          addSystemNote(
            history,
            "Conversation stopped to prevent an endless source loop."
          );

          finished = true;
          return;
        }

        if (queue.length > 1) {
          showChoices(
            queue.map(id => {
              const target = byId.get(id);

              return {
                label: target
                  ? decode(target, dictionary)
                  : "Unavailable response",
                ids: [id],
                kind: "outgoing"
              };
            })
          );

          for (
            const button of choices.querySelectorAll(
              "button.choice"
            )
          ) {
            button.dataset.kimChoiceKind = "outgoing";
          }

          return;
        }

        const id = queue.shift();
        const node = byId.get(id);

        if (!node) {
          addSystemNote(
            history,
            "A referenced dialogue node is missing from the source."
          );

          finished = true;
          return;
        }

        if (visitedThisRun.has(id)) {
          addSystemNote(
            history,
            "A repeated dialogue connection was stopped."
          );

          finished = true;
          return;
        }

        visitedThisRun.add(id);

        const type = shortType(node);

        if (type === TYPE.END) {
          let message = "Chat finished.";

          if (chemistry) {
            message +=
              ` Chemistry change: ${chemistry > 0 ? "+" : ""}${chemistry}.`;

            chemistry = 0;
          }

          if (node.Content) {
            message +=
              ` The next chat after this would be ${node.Content}.`;
          }

          addSystemNote(history, message);

          finished = true;
          return;
        }

        if (type === TYPE.START) {
          queue = getOutgoing(node);
          continue;
        }

        if (type === TYPE.DIALOGUE) {
          const speaker = inferSpeaker(
            node,
            characterName
          );

          const message = addMessage(
            history,
            speaker,
            decode(node, dictionary),
            "",
            node.Id
          );

          if (chemistry) {
            const delta = createElement(
              "span",
              "system-note",
              `+${chemistry} Chemistry`
            );

            message.appendChild(delta);
            chemistry = 0;
          }

          if (node.Transmission) {
            addSystemNote(
              history,
              `Transmission record: ${node.Transmission}`
            );
          }

          queue = getOutgoing(node);
          continue;
        }

        if (type === TYPE.PLAYER) {
          addMessage(
            history,
            "You",
            decode(node, dictionary),
            "",
            node.Id
          );

          queue = getOutgoing(node);
          continue;
        }

        if (type === TYPE.CHEMISTRY) {
          chemistry += Number(node.ChemistryDelta || 0);
          queue = getOutgoing(node);
          continue;
        }

        if (CONDITION_TYPES.has(type)) {
          const branches = getNodeBranches(node);

          if (branches.length) {
            const label =
              type === TYPE.CHECK_COUNTER
                ? `${node.CounterName || "Counter"} condition`
                : type === TYPE.CHECK_SCRIPT
                  ? `${node.Script?.Script || "Game"}: ${node.Script?.Function || "condition"}`
                  : type === TYPE.CHECK_BOOLEAN
                    ? `Boolean ${node.Content || "condition"}`
                    : "Conditional dialogue";

            addSystemNote(history, label);
            showChoices(branches, node.Id);
            return;
          }

          addSystemNote(
            history,
            `Conditional node ${node.Id} has no available paths.`
          );

          finished = true;
          return;
        }

        if (type === TYPE.SET_BOOLEAN) {
          addSystemNote(
            history,
            `Boolean ${node.Content || ""} is now true.`
          );

          queue = getOutgoing(node);
          continue;
        }

        if (type === TYPE.RESET_BOOLEAN) {
          addSystemNote(
            history,
            `Boolean ${node.Content || ""} is now false.`
          );

          queue = getOutgoing(node);
          continue;
        }

        if (type === TYPE.INC_COUNTER) {
          addSystemNote(
            history,
            `Counter update: ${node.Content || "unknown counter"}.`
          );

          queue = getOutgoing(node);
          continue;
        }

        if (type === TYPE.SPECIAL) {
          if (node.OtherDialogueInfos?.length) {
            for (const info of node.OtherDialogueInfos) {
              addSystemNote(
                history,
                `${info.Tag || "Special dialogue"} would be queued in ${info.Dialogue || "another conversation"}.`
              );
            }
          } else {
            addSystemNote(
              history,
              "Special completion event."
            );
          }

          queue = getOutgoing(node);
          continue;
        }

        if (type === TYPE.SCRIPT) {
          addSystemNote(
            history,
            `Game script condition: ${node.Script?.Function || "unknown function"}.`
          );

          queue = getOutgoing(node);
          continue;
        }

        addSystemNote(
          history,
          `Source event: ${type}.`
        );

        queue = getOutgoing(node);
      }

      if (!finished && !choices.children.length) {
        finished = true;
        addSystemNote(history, "End of conversation.");
      }
    }

    follow(getOutgoing(start));

    return conversation;
  }

  async function fetchJson(url, label) {
    let response;

    try {
      response = await fetch(url, {
        mode: "cors",
        credentials: "omit"
      });
    } catch (error) {
      throw new Error(
        `Could not connect to ${label}.`
      );
    }

    if (!response.ok) {
      throw new Error(
        `${label} request failed (HTTP ${response.status}).`
      );
    }

    try {
      return await response.json();
    } catch (error) {
      throw new Error(
        `${label} returned invalid JSON.`
      );
    }
  }

  /*
   * INTEGRATED KIM SOURCE AUDIT
   *
   * This audits every character source, not just the
   * character page currently being viewed.
   *
   * Errors:
   * - Missing or duplicate node IDs.
   * - Broken node references.
   * - Unknown node types.
   *
   * Review:
   * - Unreachable nodes.
   * - Missing English localisation.
   * - Conditional nodes without usable branches.
   *
   * Review findings are not automatically treated as errors.
   */

  function collectReferences(node) {
    const references = [];

    function add(values, label) {
      if (!Array.isArray(values)) return;

      for (const value of values) {
        references.push({
          id: String(value),
          source: label
        });
      }
    }

    add(node.Outgoing, "Outgoing");

    if (Array.isArray(node.Outputs)) {
      node.Outputs.forEach((output, index) => {
        add(
          output?.Outgoing,
          `Outputs[${index}]`
        );
      });
    }

    add(node.TrueNodes, "TrueNodes");
    add(node.FalseNodes, "FalseNodes");

    return references;
  }

  function auditCharacter(character, nodes, dictionary) {
    const result = {
      character: character.name,
      file: character.file,
      nodeCount: Array.isArray(nodes) ? nodes.length : 0,
      starts: 0,
      errors: [],
      review: [],
      unknownTypes: [],
      reachable: 0,
      unreachable: 0
    };

    if (!Array.isArray(nodes)) {
      result.errors.push(
        "Dialogue source is not an array."
      );

      return result;
    }

    const byId = new Map();
    const duplicateIds = new Set();

    for (const node of nodes) {
      if (
        node?.Id === undefined ||
        node?.Id === null
      ) {
        result.errors.push(
          "A source node has no ID."
        );

        continue;
      }

      const id = String(node.Id);

      if (byId.has(id)) {
        duplicateIds.add(id);
      } else {
        byId.set(id, node);
      }
    }

    for (const id of duplicateIds) {
      result.errors.push(
        `Duplicate node ID: ${id}.`
      );
    }

    const starts = nodes.filter(
      node => shortType(node) === TYPE.START
    );

    result.starts = starts.length;

    if (!starts.length) {
      result.errors.push(
        "No conversation starting nodes were found."
      );
    }

    const adjacency = new Map();

    for (const node of nodes) {
      if (
        node?.Id === undefined ||
        node?.Id === null
      ) {
        continue;
      }

      const id = String(node.Id);
      const type = shortType(node);

      if (!KNOWN_TYPES.has(type)) {
        result.unknownTypes.push(
          `${id}: ${type || "Unknown type"}`
        );
      }

      const references = collectReferences(node);
      adjacency.set(
        id,
        references.map(reference => reference.id)
      );

      for (const reference of references) {
        if (!byId.has(reference.id)) {
          result.errors.push(
            `Node ${id} has broken ${reference.source} reference to ${reference.id}.`
          );
        }
      }

      if (CONDITION_TYPES.has(type)) {
        const branches = getNodeBranches(node);

        if (!branches.length) {
          result.review.push(
            `Conditional node ${id} has no usable branches.`
          );
        }
      }

      if (
        dictionary &&
        (node.LocTag || node.Content)
      ) {
        const keys = [node.LocTag, node.Content]
          .filter(Boolean);

        const hasTranslation = keys.some(
          key =>
            Object.prototype.hasOwnProperty.call(
              dictionary,
              key
            )
        );

        const hasPlainText = keys.some(
          key =>
            !String(key).startsWith(
              "/Lotus/Language/"
            )
        );

        if (!hasTranslation && !hasPlainText) {
          result.review.push(
            `Node ${id} has no English localisation.`
          );
        }
      }
    }

    /*
     * Traverse all known graph connections from every
     * conversation starting node.
     */
    const visited = new Set();
    const queue = starts.map(node => String(node.Id));

    while (queue.length) {
      const id = queue.shift();

      if (visited.has(id)) continue;
      if (!byId.has(id)) continue;

      visited.add(id);

      const targets = adjacency.get(id) || [];

      for (const target of targets) {
        if (
          byId.has(target) &&
          !visited.has(target)
        ) {
          queue.push(target);
        }
      }
    }

    result.reachable = visited.size;
    result.unreachable = Math.max(
      0,
      nodes.length - visited.size
    );

    if (result.unreachable) {
      result.review.push(
        `${result.unreachable} source nodes are not reachable from a conversation start.`
      );
    }

    if (result.unknownTypes.length) {
      result.review.push(
        `${result.unknownTypes.length} unrecognised node type(s) need handler review.`
      );
    }

    return result;
  }

  function createAuditPanel() {
    let panel = document.getElementById(
      "kim-integrated-audit"
    );

    if (panel) return panel;

    panel = createElement(
      "details",
      "kim-integrated-audit"
    );

    panel.id = "kim-integrated-audit";

    const summary = createElement(
      "summary",
      "",
      "KIM Source Audit — all 13 characters"
    );

    const content = createElement(
      "div",
      "kim-audit-content"
    );

    panel.append(summary, content);

    const style = createElement("style");

    style.textContent = `
      #kim-integrated-audit {
        margin: 24px 0;
        padding: 14px;
        border: 1px solid #d4af37;
        background: #111;
        color: #eee;
        border-radius: 5px;
      }

      #kim-integrated-audit > summary {
        color: #d4af37;
        font-weight: bold;
        cursor: pointer;
      }

      #kim-integrated-audit .kim-audit-content {
        margin-top: 14px;
        line-height: 1.6;
        overflow-wrap: anywhere;
      }

      #kim-integrated-audit .kim-audit-character {
        padding: 10px 0;
        border-top: 1px solid #333;
      }

      #kim-integrated-audit .kim-audit-character h3 {
        margin: 0 0 6px;
        color: #d4af37;
        font-size: 1em;
      }

      #kim-integrated-audit .kim-audit-error {
        color: #ff7777;
      }

      #kim-integrated-audit .kim-audit-review {
        color: #e5c76b;
      }

      #kim-integrated-audit .kim-audit-pass {
        color: #8bd49a;
      }

      #kim-integrated-audit .kim-audit-muted {
        color: #aaa;
        font-size: .9em;
      }
    `;

    document.head.appendChild(style);

    const list = document.getElementById(
      "kim-conversations"
    );

    if (list?.parentNode) {
      list.parentNode.insertBefore(
        panel,
        list.nextSibling
      );
    }

    return panel;
  }

  function renderAudit(results, loadingErrors) {
    const panel = createAuditPanel();
    const content = panel.querySelector(
      ".kim-audit-content"
    );

    if (!content) return;

    content.replaceChildren();

    const totalNodes = results.reduce(
      (sum, result) => sum + result.nodeCount,
      0
    );

    const totalStarts = results.reduce(
      (sum, result) => sum + result.starts,
      0
    );

    const totalErrors = results.reduce(
      (sum, result) => sum + result.errors.length,
      0
    );

    const totalReview = results.reduce(
      (sum, result) => sum + result.review.length,
      0
    );

    const heading = createElement(
      "p",
      "",
      `${results.length}/${CHARACTERS.length} character sources checked · ${totalNodes.toLocaleString()} nodes · ${totalStarts.toLocaleString()} conversation starts`
    );

    content.appendChild(heading);

    const overall = createElement(
      "p",
      totalErrors
        ? "kim-audit-error"
        : totalReview || loadingErrors.length
          ? "kim-audit-review"
          : "kim-audit-pass",
      totalErrors
        ? `${totalErrors} source error(s) found.`
        : totalReview || loadingErrors.length
          ? "No critical source errors found, but some items need review."
          : "All checked source files passed."
    );

    content.appendChild(overall);

    for (const error of loadingErrors) {
      content.appendChild(
        createElement(
          "p",
          "kim-audit-error",
          error
        )
      );
    }

    for (const result of results) {
      const section = createElement(
        "section",
        "kim-audit-character"
      );

      const title = createElement(
        "h3",
        "",
        result.character
      );

      section.appendChild(title);

      section.appendChild(
        createElement(
          "p",
          "kim-audit-muted",
          `${result.nodeCount.toLocaleString()} nodes · ${result.starts} conversation starts · ${result.reachable.toLocaleString()} reachable · ${result.unreachable.toLocaleString()} unreachable`
        )
      );

      if (
        !result.errors.length &&
        !result.review.length
      ) {
        section.appendChild(
          createElement(
            "p",
            "kim-audit-pass",
            "No source issues detected."
          )
        );
      }

      for (const error of result.errors) {
        section.appendChild(
          createElement(
            "p",
            "kim-audit-error",
            `ERROR: ${error}`
          )
        );
      }

      for (const item of result.review) {
        section.appendChild(
          createElement(
            "p",
            "kim-audit-review",
            `REVIEW: ${item}`
          )
        );
      }

      content.appendChild(section);
    }

    panel.dataset.kimAuditComplete = "true";
    panel.dataset.kimAuditErrors = String(totalErrors);
    panel.dataset.kimAuditReview = String(totalReview);
  }

  async function auditAllCharacters(
    dictionary,
    currentFile,
    currentNodes
  ) {
    const results = [];
    const loadingErrors = [];

    const panel = createAuditPanel();
    const content = panel.querySelector(
      ".kim-audit-content"
    );

    if (content) {
      content.textContent =
        "Checking all 13 character dialogue sources…";
    }

    /*
     * Limit simultaneous source requests to avoid
     * unnecessary load on the upstream repository.
     */
    const concurrency = 3;
    let nextIndex = 0;

    async function worker() {
      while (nextIndex < CHARACTERS.length) {
        const character = CHARACTERS[nextIndex++];

        try {
          let nodes;

          if (character.file === currentFile) {
            nodes = currentNodes;
          } else {
            const filename =
              `${character.file}Dialogue_rom.dialogue.json`;

            nodes = await fetchJson(
              `${DATA_ROOT}/data/${filename}`,
              `${character.name} dialogue source`
            );
          }

          results.push(
            auditCharacter(
              character,
              nodes,
              dictionary
            )
          );

        } catch (error) {
          loadingErrors.push(
            `${character.name}: Could not audit source — ${error.message}`
          );
        }
      }
    }

    await Promise.all(
      Array.from(
        { length: concurrency },
        () => worker()
      )
    );

    /*
     * Keep the report in the original character order.
     */
    results.sort(
      (a, b) =>
        CHARACTERS.findIndex(
          character => character.file === a.file
        ) -
        CHARACTERS.findIndex(
          character => character.file === b.file
        )
    );

    renderAudit(results, loadingErrors);

    console.info(
      "[KIM AUDIT]",
      {
        charactersChecked: results.length,
        expectedCharacters: CHARACTERS.length,
        loadingErrors,
        results
      }
    );

    return {
      results,
      loadingErrors
    };
  }

  /*
   * Load and display the individual character page.
   */
  async function loadCharacterPage() {
    const host = document.querySelector(
      "[data-kim-file]"
    );

    if (!host) return;

    const file = host.dataset.kimFile;
    const characterName =
      host.dataset.kimName || "KIM";

    const status = document.getElementById(
      "kim-status"
    );

    const list = document.getElementById(
      "kim-conversations"
    );

    if (!status || !list) return;

    try {
      status.textContent = "Loading conversations…";

      const [nodes, dictionary] = await Promise.all([
        fetchJson(
          `${DATA_ROOT}/data/${file}Dialogue_rom.dialogue.json`,
          "character dialogue data"
        ),

        fetchJson(
          DICT_URL,
          "English localisation dictionary"
        )
      ]);

      if (!Array.isArray(nodes)) {
        throw new Error(
          "Character dialogue data has an unexpected format."
        );
      }

      if (
        !dictionary ||
        typeof dictionary !== "object" ||
        Array.isArray(dictionary)
      ) {
        throw new Error(
          "The English dictionary has an unexpected format."
        );
      }

      let metadata = null;

      try {
        metadata = await fetchJson(
          `${META_ROOT}/${file}Dialogue_rom.dialogue.json`,
          "optional conversation metadata"
        );
      } catch (_) {
        metadata = null;
      }

      const byId = new Map(
        nodes.map(node => [node.Id, node])
      );

      const starts = nodes.filter(
        node => shortType(node) === TYPE.START
      );

      if (!starts.length) {
        throw new Error(
          "No conversation starting points were found."
        );
      }

      const groups = new Map();

      for (const start of starts) {
        const label = rankLabel(start.Content);

        if (!groups.has(label)) {
          groups.set(label, []);
        }

        groups.get(label).push(start);
      }

      const sortedGroups = [...groups.entries()]
        .sort(([a], [b]) => {
          const rankA = Number(
            a.match(/\d+/)?.[0] || Infinity
          );

          const rankB = Number(
            b.match(/\d+/)?.[0] || Infinity
          );

          return rankA - rankB;
        });

      for (const [, conversations] of sortedGroups) {
        conversations.sort((a, b) => {
          const difference =
            conversationNumber(a) -
            conversationNumber(b);

          return difference ||
            Number(a.Id) - Number(b.Id);
        });
      }

      const fragment =
        document.createDocumentFragment();

      for (
        const [groupName, conversations]
        of sortedGroups
      ) {
        fragment.appendChild(
          createElement(
            "h2",
            "section-title",
            groupName
          )
        );

        for (
          const [index, start]
          of conversations.entries()
        ) {
          const details = createElement(
            "details",
            "conversation"
          );

          const summary = createElement(
            "summary",
            "",
            start.Content ||
              `Conversation ${index + 1}`
          );

          details.appendChild(summary);

          const body = buildConversation(
            start,
            byId,
            dictionary,
            characterName
          );

          details.appendChild(body);
          fragment.appendChild(details);
        }
      }

      list.replaceChildren(fragment);

      const birthdayCount =
        metadata?.Events?.filter(
          event => event.Tag === "Birthday"
        ).length || 0;

      status.textContent =
        `${starts.length} conversations available` +
        (
          birthdayCount
            ? ` · ${birthdayCount} birthday event record(s)`
            : ""
        ) +
        ".";

      console.info(
        `[KIM] ${characterName}: ${nodes.length} source nodes, ${starts.length} conversations loaded.`
      );

      /*
       * Run the integrated audit after the current
       * character's conversations have loaded.
       */
      auditAllCharacters(
        dictionary,
        file,
        nodes
      ).catch(error => {
        console.error(
          "[KIM AUDIT] Integrated audit failed:",
          error
        );

        const panel = createAuditPanel();
        const content = panel.querySelector(
          ".kim-audit-content"
        );

        if (content) {
          content.textContent =
            `The integrated audit could not complete: ${error.message}`;
        }
      });

    } catch (error) {
      status.textContent =
        `KIM could not load: ${error.message}`;

      list.replaceChildren(
        createElement(
          "div",
          "empty",
          "The dialogue could not be loaded. Please try again later."
        )
      );

      console.error(
        "[KIM] Loading error:",
        error
      );
    }
  }

  document.addEventListener(
    "DOMContentLoaded",
    loadCharacterPage
  );
})();