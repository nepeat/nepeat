# Model providers with an API key in Vault/OpenBao (secret/infra/ai/<path>,
# field "key"). Shared by agent-provider-key, with-agent-provider-keys and the
# Mac's agent-vault. `aliases` are other variables that may hold the key.
{
  opencode = { path = "opencode"; variable = "OPENCODE_API_KEY"; aliases = [ "OPENCODE_GO_KEY" ]; };
  openrouter = { path = "openrouter"; variable = "OPENROUTER_API_KEY"; aliases = [ "OPENROUTER_KEY" ]; };
  volcengine-ark = { path = "volcengine_ark"; variable = "ARK_API_KEY"; };
  deepseek = { path = "deepseek"; variable = "DEEPSEEK_API_KEY"; };
  fireworks = { path = "fireworks"; variable = "FIREWORKS_API_KEY"; aliases = [ "FIREWORKS_NEXUS_KEY" ]; };
}
