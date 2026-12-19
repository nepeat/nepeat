{
  # DSH uses the home patch for deployment-wide providers. Its profile
  # patches and credential store remain writable by DSH.
  home.file.".dsh/cordis.patch.yml".source = ./cordis.patch.yml;
}
