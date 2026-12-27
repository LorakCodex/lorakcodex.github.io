
(() => {
  "use strict";

  const DATA_ROOT = "https://raw.githubusercontent.com/Sainan/warframe-kim-dialogues/senpai";
  const DICT_URL = `${DATA_ROOT}/dicts/en.json`;
  const META_ROOT = `${DATA_ROOT}/metadata`;
  const MAX_STEPS = 10000;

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

  const CONDITION_TYPES = new Set([
    TYPE.CHECK_BOOLEAN,
    TYPE.CHECK_SCRIPT,
    TYPE.CHECK_MULTI,
    TYPE.CHECK_COUNTER
  ]);

  const shortType = node => (node?.type || "").split("/").pop();

  function decode(node, dictionary) {
    const keys = [node?.LocTag, node?.Content];

    for (const key of keys) {
      if (key && Object.prototype.hasOwnProperty.call(dictionary, key)) {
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

    const match = String(node?.LocTag || "").match(/(?:Txt|Message)([A-Za-z]+)_/);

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

  function addMessage(history, speaker, text, className = "", nodeId = null) {
    const message = createElement("div", `message ${className}`.trim());

    if (nodeId !== null && nodeId !== undefined) {
      message.dataset.kimNodeId = String(nodeId);
    }

    const name = createElement("span", "speaker", speaker);
    message.appendChild(name);

    const content = createElement("div", "message-text");
    content.textContent = text || "\u200b";
    message.appendChild(content);

    history.appendChild(message);

    return message;
  }

  function addSystemNote(history, text) {
    history.appendChild(createElement("div", "system-note", text));
  }

  /*
   * Match the source graph's branch priority:
   * 1. Non-empty Outputs take priority.
   * 2. Otherwise use TrueNodes and FalseNodes.
   * 3. Empty branches are not offered as clickable choices.
   */
  function getNodeBranches(node) {
    let branches = [];

    if (Array.isArray(node.Outputs) && node.Outputs.length) {
      branches = node.Outputs.map((output, index) => ({
        label: output.Expression || `Path ${index + 1}`,
        ids: Array.isArray(output.Outgoing) ? output.Outgoing : [],
        kind: "output"
      }));
    } else if (
      Array.isArray(node.TrueNodes) ||
      Array.isArray(node.FalseNodes)
    ) {
      branches = [
        {
          label: "Condition is true",
          ids: Array.isArray(node.TrueNodes) ? node.TrueNodes : [],
          kind: "true"
        },
        {
          label: "Condition is false",
          ids: Array.isArray(node.FalseNodes) ? node.FalseNodes : [],
          kind: "false"
        }
      ];
    }

    return branches.filter(branch => branch.ids.length > 0);
  }

  function getOutgoing(node) {
    return Array.isArray(node?.Outgoing) ? node.Outgoing : [];
  }

  function rankLabel(id) {
    const match = String(id || "").match(/Rank(\d+)/i);

    return match
      ? `Chemistry Rank ${match[1]}`
      : "Special / other conversation";
  }

  function conversationNumber(start) {
    const match = String(start.Content || "").match(/Convo(\d+)/i);
    return match ? Number(match[1]) : Infinity;
  }

  function buildConversation(start, byId, dictionary, characterName) {
    const conversation = createElement("div", "conversation-body");
    const history = createElement("div", "conversation-history");
    const choices = createElement("div", "conversation-choices");

    conversation.append(history, choices);

    conversation.dataset.kimStartNodeId = String(start.Id);

    let chemistry = 0;
    let steps = 0;
    let finished = false;
    let busy = false;

    function clearChoices() {
      choices.replaceChildren();
    }

    function showChoice(label, callback, metadata = {}) {
      const button = createElement("button", "choice", `• ${label}`);

      button.type = "button";

      button.dataset.kimChoiceKind = metadata.kind || "unknown";

      if (metadata.sourceId !== undefined && metadata.sourceId !== null) {
        button.dataset.kimChoiceSourceId = String(metadata.sourceId);
      }

      if (Array.isArray(metadata.targets)) {
        button.dataset.kimChoiceTargets = JSON.stringify(
          metadata.targets.map(String)
        );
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
          () => {
            // The selected response is displayed by its own source node.
            follow(branch.ids);
          },
          {
            kind: branch.kind || "branch",
            sourceId: sourceNodeId,
            targets: branch.ids
          }
        );
      }

      if (!branches.length) {
        finished = true;
        addSystemNote(history, "No further conversation paths are available.");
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

          // Record that these buttons came from a multi-target
          // ordinary connection rather than a conditional node.
          for (const button of choices.querySelectorAll("button.choice")) {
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
            message += ` Chemistry change: ${chemistry > 0 ? "+" : ""}${chemistry}.`;
            chemistry = 0;
          }

          if (node.Content) {
            message += ` The next chat after this would be ${node.Content}.`;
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
          const speaker = inferSpeaker(node, characterName);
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
            const label = type === TYPE.CHECK_COUNTER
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
            addSystemNote(history, "Special completion event.");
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

        addSystemNote(history, `Source event: ${type}.`);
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
      throw new Error(`Could not connect to ${label}.`);
    }

    if (!response.ok) {
      throw new Error(
        `${label} request failed (HTTP ${response.status}).`
      );
    }

    try {
      return await response.json();
    } catch (error) {
      throw new Error(`${label} returned invalid JSON.`);
    }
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
      status.textContent = "Loading conversations…";

      const [nodes, dictionary] = await Promise.all([
        fetchJson(
          `${DATA_ROOT}/data/${file}Dialogue_rom.dialogue.json`,
          "character dialogue data"
        ),
        fetchJson(DICT_URL, "English localisation dictionary")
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

      const byId = new Map(nodes.map(node => [node.Id, node]));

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

      const sortedGroups = [...groups.entries()].sort(([a], [b]) => {
        const rankA = Number(a.match(/\d+/)?.[0] || Infinity);
        const rankB = Number(b.match(/\d+/)?.[0] || Infinity);

        return rankA - rankB;
      });

      for (const [, conversations] of sortedGroups) {
        conversations.sort((a, b) => {
          const difference =
            conversationNumber(a) - conversationNumber(b);

          return difference || Number(a.Id) - Number(b.Id);
        });
      }

      const fragment = document.createDocumentFragment();

      for (const [groupName, conversations] of sortedGroups) {
        fragment.appendChild(
          createElement("h2", "section-title", groupName)
        );

        for (const [index, start] of conversations.entries()) {
          const details = createElement("details", "conversation");

          const summary = createElement(
            "summary",
            "",
            start.Content || `Conversation ${index + 1}`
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
        (birthdayCount
          ? ` · ${birthdayCount} birthday event record(s)`
          : "") +
        ".";

      console.info(
        `[KIM] ${characterName}: ${nodes.length} source nodes, ${starts.length} conversations loaded.`
      );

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

      console.error("[KIM] Loading error:", error);
    }
  }

  document.addEventListener(
    "DOMContentLoaded",
    loadCharacterPage
  );
})();
