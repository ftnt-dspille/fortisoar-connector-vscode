# Export a tarball

When your connector works locally and you're ready to ship it to a FortiSOAR
instance, right-click the connector → **Export Connector as Tarball**.

The output is a `.tgz` matching FortiSOAR's expected layout, with the same
exclusions used by the official PyCharm plugin (`__pycache__`, `*.pyc`,
`.git`, `local_data.json`, IDE dirs). Default output path is
`<connector>/build/<name>-<version>.tgz`.

That's the loop: Configure → Run → Debug → Test → Export. You're done.
