# session titles

catbot speaks session titles aloud. when your task changes enough that its
automatic title would mislead the listener, give your own session a short name
for the current work. keep a name the caller chose until they ask to change it.

in a codex task, use `set_thread_title` on the calling thread. in an orca native
chat, `orca chat rename --name "Short title"` renames the current chat. when
handling a voice request, use `rename_session` with the target's stable orca ID
and confirm the name from its receipt.
