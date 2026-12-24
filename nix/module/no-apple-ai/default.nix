# Turns Apple Intelligence off, removes its on-device models and stops them
# downloading again, without touching /System or needing SIP off.
#
# macOS only lets a person install a configuration profile, so this takes two
# switches: the first opens the profile for approval, and the next one after
# approval removes the models. Later switches do nothing unless the profile
# changed or models came back.
#
# To undo, drop `noAppleAI.enable`, switch, then run
#   sudo profiles remove -identifier com.nepeat.no-apple-ai
# and turn Apple Intelligence on in System Settings to download the models again.
{ config, lib, pkgs, ... }:
let
  identifier = "com.nepeat.no-apple-ai";

  # Asset sets and the asset type each one downloads. Dictation uses other sets
  # (com.apple.speech.automaticspeechrecognition, com.apple.siri.understanding).
  models = {
    "com.apple.modelcatalog" = "com.apple.MobileAsset.UAF.FM.GenerativeModels";
    "com.apple.MobileAsset.UAF.FM.Visual" = "com.apple.MobileAsset.UAF.FM.Visual";
  };

  restrictions = lib.genAttrs [
    "allowExternalIntelligenceIntegrations"
    "allowExternalIntelligenceIntegrationsSignIn"
    "allowGenmoji"
    "allowImagePlayground"
    "allowMailSmartReplies"
    "allowMailSummary"
    "allowNotesTranscriptionSummary"
    "allowSafariSummary"
    "allowWritingTools"
  ] (_: false);

  preferences = {
    "com.apple.MobileSMS".messageSummarizationEnabled = false;
    "group.com.apple.mail" = {
      DisableAutomaticMessageSummarization = true;
      PersonalizedSmartReplies = false;
    };
    "group.com.apple.usernoted".summarize_previews = false;
    # A folder that does not exist on Apple's own server, so a download fails at
    # once. An unreachable host is retried for hours and stalls macOS updates:
    # https://github.com/omlahore/RemoveMacAI/issues/109
    "com.apple.MobileAsset" = lib.mapAttrs' (_: type: lib.nameValuePair
      "DownloadServerBaseURLOverride-${type}"
      "https://updates.cdn-apple.com/apple-intelligence-blocked/") models;
  };

  uuid = seed:
    let part = lib.substring; h = builtins.hashString "sha256" seed; in
    lib.toUpper "${part 0 8 h}-${part 8 4 h}-5${part 13 3 h}-8${part 17 3 h}-${part 20 12 h}";

  payload = type: suffix: name: {
    PayloadType = type;
    PayloadVersion = 1;
    PayloadIdentifier = "${identifier}.${suffix}";
    PayloadUUID = uuid "${identifier}.${suffix}";
    PayloadDisplayName = name;
  };

  content = [
    (payload "com.apple.applicationaccess" "restrictions" "Restrictions" // restrictions)
  ] ++ lib.mapAttrsToList (domain: settings:
    payload "com.apple.ManagedClient.preferences" "preferences.${domain}" domain // {
      PayloadContent.${domain}.Forced = [ { mcx_preference_settings = settings; } ];
    }) preferences;

  # Follows the content, so an installed profile with another UUID is outdated.
  profileUUID = uuid (builtins.toJSON content);

  profile = pkgs.writeText "no-apple-ai.mobileconfig" (lib.generators.toPlist { escape = true; } {
    PayloadType = "Configuration";
    PayloadVersion = 1;
    PayloadIdentifier = identifier;
    PayloadUUID = profileUUID;
    PayloadDisplayName = "No Apple Intelligence";
    PayloadDescription =
      "Turns Apple Intelligence features off and stops its models downloading. Remove this profile to undo.";
    PayloadOrganization = "nepeat/nepeat";
    PayloadScope = "System";
    PayloadRemovalDisallowed = false;
    PayloadContent = content;
  });

  removeModels = pkgs.runCommandCC "remove-models" { meta.mainProgram = "remove-models"; } ''
    mkdir -p $out/bin
    $CC -fobjc-arc -Wall -Werror -framework Foundation ${./remove-models.m} -o $out/bin/remove-models
  '';

  activate = pkgs.writeShellApplication {
    name = "no-apple-ai";
    text = ''
      user=$(/usr/bin/stat -f %Su /dev/console)
      if [ "$user" = root ]; then
        echo "no-apple-ai: nobody is logged in at the screen; skipped"
        exit 0
      fi
      as_user() {
        /bin/launchctl asuser "$(/usr/bin/id -u "$user")" /usr/bin/sudo -u "$user" -- "$@"
      }

      installed=$(/usr/bin/profiles show -all)
      if [[ "$installed" == *${profileUUID}* ]]; then
        as_user ${lib.getExe removeModels} ${lib.escapeShellArgs (lib.concatLists (lib.mapAttrsToList (set: type: [ set type ]) models))}
      else
        echo "no-apple-ai: approve \"No Apple Intelligence\" in System Settings > General > Device Management,"
        echo "no-apple-ai: then switch again to remove the models"
        as_user /usr/bin/open ${profile}
        sleep 1
        as_user /usr/bin/open "x-apple.systempreferences:com.apple.Profiles-Settings.extension"
      fi
    '';
  };
in
{
  options.noAppleAI.enable =
    lib.mkEnableOption "removal of Apple Intelligence and its on-device models";

  config = lib.mkIf config.noAppleAI.enable {
    system.activationScripts.postActivation.text = ''
      ${lib.getExe activate} || echo "no-apple-ai: did not finish; the next switch retries" >&2
    '';
  };
}
