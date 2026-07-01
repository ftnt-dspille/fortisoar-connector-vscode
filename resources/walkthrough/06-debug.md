# Debug with breakpoints

Set a breakpoint inside `operations.py`, then right-click an operation →
**Debug Operation**. The extension generates a `debugpy` launch
on the fly, attaches, and runs the same engine entrypoint Run uses.

Connector stdout/stderr is mirrored from the debug session into the
**FortiSOAR** Output channel, so results show up in the same place whether
you Run or Debug.
