<?php
use dokuwiki\Extension\AuthPlugin;

class auth_plugin_authgate extends AuthPlugin
{
    public function __construct()
    {
        $this->cando['external'] = true;
        $this->cando['logout'] = true;
    }

    public function getUserData($user, $requireGroups = true)
    {
        $accounts = json_decode(file_get_contents('/data/accounts.json'), true);
        if (!isset($accounts[$user])) return false;
        return ['name' => $user, 'mail' => '', 'grps' => [$accounts[$user]]];
    }

    public function trustExternal($user, $pass, $sticky = false)
    {
        global $USERINFO;
        $USERINFO = $this->getUserData($_SERVER['REMOTE_USER'] ?? '');
        if (!$USERINFO) {
            http_response_code(403);
            exit;
        }
        return true;
    }

    public function logOff()
    {
        header('Location: /oauth2/logout');
        exit;
    }
}
