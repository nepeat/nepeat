# Model routes for dsh, plus the list of them a subagent may be started on.
{ lib }:
let
  readJSON = file: builtins.fromJSON (builtins.readFile file);

  # Volcengine Ark (coding plan), the same endpoint and key as OMP. Not in
  # dsh's pi-ai catalog, so its models are explicit: context windows come from
  # OMP's snapshot (just update-ark-context), thinking levels from
  # ark-reasoning.json. Models the coding plan rejects are left out; one new to
  # the snapshot shows up without levels until added there.
  arkReasoning = readJSON ./ark-reasoning.json;
  arkModels = removeAttrs (readJSON ../omp/ark-context.json) arkReasoning.unavailable;
  # just update-opencode-go-models / update-openrouter-models. A catalog route
  # can't take models newer than dsh's bundled catalog; those ("extra") get the
  # companion routes opencode-go-new / openrouter-new, absent while empty.
  opencodeGo = readJSON ./opencode-go-models.json;
  openrouter = readJSON ./openrouter-models.json;

  nexusModels = [{
    id = "auto"; # picks the served model per request
    name = "Nexus Auto";
    reasoningEfforts = lib.genAttrs [ "low" "medium" "high" "xhigh" "max" ] lib.id;
  }];
  onRoute = provider: map (model: { inherit provider model; });
  ids = map (m: m.id);
in
{
  # In the global patch, so every profile (acp, web, …) has it.
  nexus = {
    provider = "fireworks-nexus";
    displayName = "Fireworks Nexus";
    apiKeyEnv = "FIREWORKS_API_KEY";
    api = "openai-completions";
    baseURL = "https://api.fireworks.ai/inference/v1";
    compat.maxTokensField = "max_tokens";
    models = nexusModels;
  };

  providers = {
    # catalog routes: dsh's pi-ai supplies endpoints, protocols and models
    opencode-go = {
      apiKeyEnv = "OPENCODE_API_KEY";
      retryPolicy = {
        mode = "normal";
        maxRetries = 5;
        retryableCodes = [ "EMPTY_RESPONSE" "INVALID_TOOL_ARGUMENTS" "RATE_LIMIT" "SERVER" "TIMEOUT" "TRANSPORT" "STREAM_CLOSED" ];
      };
    };
    openrouter.apiKeyEnv = "OPENROUTER_API_KEY";

    volcengine-ark = {
      displayName = "Volcengine Ark";
      apiKeyEnv = "ARK_API_KEY";
      api = "openai-completions";
      baseURL = "https://ark.cn-beijing.volces.com/api/coding/v3";
      compat = { thinkingFormat = "deepseek"; supportsReasoningEffort = true; };
      models = lib.mapAttrsToList
        (id: m: { inherit id; } // m
          // lib.optionalAttrs (arkReasoning.models ? ${id}) { inherit (arkReasoning.models.${id}) reasoningEfforts; })
        arkModels;
    };
  } // lib.optionalAttrs (opencodeGo.extra != [ ]) {
    opencode-go-new = {
      displayName = "OpenCode Go (new models)";
      apiKeyEnv = "OPENCODE_API_KEY";
      api = "openai-completions";
      baseURL = "https://opencode.ai/inference/go/openai/v1";
      # as pi-ai's catalog sets them for the opencode-go chat models
      compat = { supportsStore = false; supportsDeveloperRole = false; supportsStrictMode = true; maxTokensField = "max_tokens"; };
      models = opencodeGo.extra;
    };
  } // lib.optionalAttrs (openrouter.extra != [ ]) {
    openrouter-new = {
      displayName = "OpenRouter (new models)";
      apiKeyEnv = "OPENROUTER_API_KEY";
      api = "openai-completions";
      baseURL = "https://openrouter.ai/api/v1";
      # as pi-ai's catalog sets them for OpenRouter chat models
      compat = { thinkingFormat = "openrouter"; supportsDeveloperRole = false; supportsStrictMode = true; };
      models = openrouter.extra;
    };
  };

  # dsh only allows the parent's own route unless this policy lists more.
  subagents =
    onRoute "fireworks-nexus" (ids nexusModels)
    ++ onRoute "opencode-go" opencodeGo.catalog
    ++ onRoute "opencode-go-new" (ids opencodeGo.extra)
    ++ onRoute "dsh-opencode-go" opencodeGo.live
    ++ onRoute "volcengine-ark" (lib.attrNames arkModels)
    ++ onRoute "openrouter" openrouter.models
    ++ onRoute "openrouter-new" (ids openrouter.extra);
}
