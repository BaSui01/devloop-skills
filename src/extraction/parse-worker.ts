import { parentPort } from "node:worker_threads";
import {
  detectLanguage,
  isGrammarBackedLanguage,
  loadGrammarsForLanguages,
  resetParser,
  type GrammarLanguage,
} from "./grammars.js";
import { extractFromSource } from "./tree-sitter.js";
import type { ExtractionResult, SupportedLanguage } from "./types.js";

interface WorkerMessage {
  type: "load-grammars" | "parse" | "shutdown";
  id?: number;
  filePath?: string;
  content?: string;
  language?: SupportedLanguage;
  languages?: SupportedLanguage[];
  grammarBuffers?: Record<string, Uint8Array>;
}

const PARSER_RESET_INTERVAL = 2500;
const parseCounts = new Map<GrammarLanguage, number>();

if (parentPort) {
  const port = parentPort;
  port.on("message", async (msg: WorkerMessage) => {
    if (msg.type === "load-grammars") {
      try {
        await loadGrammarsForLanguages(msg.languages ?? [], msg.grammarBuffers);
        port.postMessage({ type: "grammars-loaded" });
      } catch (err) {
        port.postMessage({
          type: "grammars-error",
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "parse") {
      const filePath = msg.filePath ?? "";
      const content = msg.content ?? "";
      const language = msg.language ?? detectLanguage(filePath, content);
      try {
        await loadGrammarsForLanguages([language], msg.grammarBuffers);
        const result = extractFromSource(filePath, content, language);
        if (isGrammarBackedLanguage(language)) {
          const count = (parseCounts.get(language) ?? 0) + 1;
          parseCounts.set(language, count);
          if (count % PARSER_RESET_INTERVAL === 0) {
            resetParser(language);
          }
        }
        port.postMessage({ type: "parse-result", id: msg.id, result });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const errorResult: ExtractionResult = {
          nodes: [],
          edges: [],
          unresolvedReferences: [],
          objectMembers: [],
          errors: [
            {
              message: `Parse worker error: ${message}`,
              filePath,
              severity: "error",
              code: "parse_error",
            },
          ],
          durationMs: 0,
          generated: false,
        };
        port.postMessage({ type: "parse-result", id: msg.id, result: errorResult });
        if (message.includes("memory access out of bounds") || message.includes("out of memory")) {
          process.exit(1);
        }
      }
      return;
    }

    if (msg.type === "shutdown") {
      port.postMessage({ type: "shutdown-ack" });
    }
  });
}
