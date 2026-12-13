// Configuración de ESLint (flat config). Cubre el código fuente TypeScript de
// src/ y tests/; el chequeo de tipos lo hace tsc (npm run typecheck), así que
// aquí se usa la config recomendada sin type-checking. eslint-config-prettier va
// al final para desactivar reglas de formato (Prettier es la autoridad de estilo).
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";
import sonarjs from "eslint-plugin-sonarjs";

export default tseslint.config(
  {
    ignores: [
      "plugins/evolutivex-agents/dist/",
      "node_modules/",
      "tests/.build/",
      "*.mjs",
      "plugins/evolutivex-agents/.claude-plugin/types/",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // El transcript enriquecido corre en el sandbox de function hooks: no puede
  // importar módulos de Node ni código de fuera de su carpeta.
  {
    files: ["plugins/evolutivex-agents/src/transcript/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*", "../*"],
              message:
                "plugins/evolutivex-agents/src/transcript/ corre en el sandbox de Claude Code: solo puede importar módulos de su propia carpeta.",
            },
          ],
        },
      ],
    },
  },
  // Tope de complejidad cognitiva por función en el código del plugin: impide
  // que vuelvan a crecer funciones difíciles de seguir (como lo fueron onStep
  // y onAppend). Solo esta regla de sonarjs; el plugin es una dependencia de
  // desarrollo y no se distribuye.
  {
    files: ["src/**", "plugins/evolutivex-agents/src/**"],
    plugins: { sonarjs },
    rules: { "sonarjs/cognitive-complexity": ["error", 15] },
  },
  prettier,
);
