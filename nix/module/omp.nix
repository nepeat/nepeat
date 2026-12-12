{ pkgs, inputs, isStandalone, ... }:
let
  configPython = pkgs.python3.withPackages (ps: [ ps.pyyaml ]);

  providerKey = pkgs.callPackage ../package/agent-provider-key.nix { };

  ompHomeConfig = {
    home.packages = [ inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.omp ];

    # the cat-reasoning rules are for non-Claude models only (Claude refuses on them)
    home.file.".omp/agent/AGENTS.md".text = builtins.readFile ./common/AGENTS.md + builtins.readFile ./common/reasoning-cat-soul.md;
    home.file.".omp/agent/PERSONALITY.md".text = builtins.readFile ./common/feral-catgirl.md + builtins.readFile ./common/reasoning-cat-style.md;

    # Use the bundled catalogs and wire protocols (Zen mixes Anthropic/OpenAI
    # endpoints). Override their credentials and discover Ark's live catalog.
    home.file.".omp/agent/models.yml".source = (pkgs.formats.yaml { }).generate "omp-models.yml" {
      providers = {
        opencode-zen.apiKey = "!${providerKey}/bin/agent-provider-key opencode";
        opencode-go.apiKey = "!${providerKey}/bin/agent-provider-key opencode";
        openrouter.apiKey = "!${providerKey}/bin/agent-provider-key openrouter";
        volcengine-ark = {
          baseUrl = "https://ark.cn-beijing.volces.com/api/coding/v3";
          api = "openai-completions";
          apiKey = "!${providerKey}/bin/agent-provider-key volcengine-ark";
          discovery = {
            type = "openai-models-list";
            # Ark uses /v3/models, not /v3/v1/models.
            injectV1 = false;
          };
          # Ark reports context_window, which generic discovery does not read.
          # Refresh the public metadata snapshot with `just update-ark-context`.
          modelOverrides = builtins.fromJSON (builtins.readFile ./omp/ark-context.json);
        };
      };
    };

    # OMP writes role selections and settings here, so keep this file mutable.
    home.activation.ompSettings = {
      after = [ "writeBoundary" ];
      before = [ ];
      data = ''
        run ${configPython}/bin/python3 - <<'PY'
        from pathlib import Path
        import tempfile
        import yaml

        directory = Path.home() / ".omp" / "agent"
        settings = directory / "config.yml"
        if not settings.exists() and (directory / "config.yaml").exists():
            settings = directory / "config.yaml"
        config = (yaml.safe_load(settings.read_text()) or {}) if settings.exists() else {}
        config.setdefault("modelRoles", {}).setdefault("default", "openrouter/moonshotai/kimi-k2.5")
        config["personality"] = "default"
        config.setdefault("startup", {})["setupWizard"] = False
        updated = yaml.safe_dump(config, sort_keys=False)
        if not settings.exists() or settings.read_text() != updated:
            directory.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as tmp:
                temporary = Path(tmp.name)
                try:
                    tmp.write(updated)
                    tmp.close()
                    if settings.exists():
                        temporary.chmod(settings.stat().st_mode & 0o777)
                    temporary.replace(settings)
                finally:
                    temporary.unlink(missing_ok=True)
        PY
      '';
    };
  };
in
if isStandalone then {
  home = ompHomeConfig.home;
} else {
  home-manager.sharedModules = [ ompHomeConfig ];
}
