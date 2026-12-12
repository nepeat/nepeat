{ pkgs, inputs, isStandalone, ... }:
let
  configPython = pkgs.python3.withPackages (ps: [ ps.pyyaml ]);

  # Resolve credentials at request time, never while evaluating/building Nix.
  # Keep compatibility with the existing vault-agent environment on other hosts.
  providerKey = pkgs.writeShellApplication {
    name = "omp-provider-key";
    runtimeInputs = [ pkgs.openbao ];
    text = ''
      for envFile in /run/secrets/opencode.env /run/secrets/ark.env; do
        if [ -r "$envFile" ]; then
          set -a
          # shellcheck disable=SC1090
          . "$envFile"
          set +a
        fi
      done

      case "''${1:-}" in
        opencode)
          key="''${OPENCODE_API_KEY:-''${OPENCODE_GO_KEY:-}}"
          secret=infra/ai/opencode
          ;;
        openrouter)
          key="''${OPENROUTER_API_KEY:-''${OPENROUTER_KEY:-}}"
          secret=infra/ai/openrouter
          ;;
        volcengine-ark)
          key="''${ARK_API_KEY:-}"
          secret=infra/ai/volcengine_ark
          ;;
        *) echo 'usage: omp-provider-key {opencode|openrouter|volcengine-ark}' >&2; exit 2 ;;
      esac

      if [ -n "$key" ]; then
        printf '%s\n' "$key"
      else
        # OMP gives command-backed keys ten seconds; fail within that window.
        # Match nixos/module/vault-agent.nix; the shell's VAULT_ADDR still
        # points at an old proxy. Keep this override local to OMP's key lookup.
        export VAULT_ADDR="''${OMP_VAULT_ADDR:-http://10.65.67.27:8201}"
        export VAULT_CLIENT_TIMEOUT=5s VAULT_MAX_RETRIES=0
        bao kv get -mount=secret -field=key "$secret"
      fi
    '';
  };

  ompHomeConfig = {
    home.packages = [ inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.omp ];

    # the cat-reasoning rules are for non-Claude models only (Claude refuses on them)
    home.file.".omp/agent/AGENTS.md".text = builtins.readFile ./common/AGENTS.md + builtins.readFile ./common/reasoning-cat-soul.md;
    home.file.".omp/agent/PERSONALITY.md".text = builtins.readFile ./common/feral-catgirl.md + builtins.readFile ./common/reasoning-cat-style.md;

    # Use the bundled catalogs and wire protocols (Zen mixes Anthropic/OpenAI
    # endpoints). Override their credentials and discover Ark's live catalog.
    home.file.".omp/agent/models.yml".source = (pkgs.formats.yaml { }).generate "omp-models.yml" {
      providers = {
        opencode-zen.apiKey = "!${providerKey}/bin/omp-provider-key opencode";
        opencode-go.apiKey = "!${providerKey}/bin/omp-provider-key opencode";
        openrouter.apiKey = "!${providerKey}/bin/omp-provider-key openrouter";
        volcengine-ark = {
          baseUrl = "https://ark.cn-beijing.volces.com/api/coding/v3";
          api = "openai-completions";
          apiKey = "!${providerKey}/bin/omp-provider-key volcengine-ark";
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
