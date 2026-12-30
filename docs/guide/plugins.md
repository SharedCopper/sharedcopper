# Plugins

Plugins add tools to the editors. The [PCB Calculator](pcb-calculator.md) and the [simulator](simulator.md) are plugins that come with SharedCopper. You can install others, and a project can offer plugins to everyone who works on it.

Choose **Plugins…** in the `⋯` (**More actions**) menu of an editor, or open **Plugins** in your settings. The list shows what each plugin may do and has a switch for each. A plugin that is on has its commands in the `⋯` menu.

## Install a plugin

1. Drop the plugin's zip or folder on the **Plugins** view, or click **Choose zip file…** or **Choose folder…**.
2. Read what the plugin will be able to do.
3. If you trust where you got it, click **Turn on**.

A plugin you install stays in this browser, for you alone. **Remove…** takes it out, with everything it keeps.

## What a plugin can do

A plugin can do only what its row says:

- Read the project you run it in, or read and change it.
- Open files that you choose, and save files.
- Copy to your clipboard.
- Send data to the sites it names, and get data from there.

It can't see your other projects, your account, or other pages. A plugin that reads your design and has a site to send to could send your design there, so turn on only plugins you trust.

A plugin's changes are yours: they show your name and the plugin's in the [history](history.md), and `Ctrl+Z` undoes them. If the project [requires review](agents.md#require-review) for agent and plugin edits, changes to the board wait in **Proposals** instead, and plugins can't change the schematic.

A plugin that stops responding says so in its window, where you can stop it. If the page closes unexpectedly while a plugin runs, that plugin is off until you turn it on again.

## Plugins in a project

If you can edit a project, choose **Plugins…** in its editor and click **Add to this project…** to offer a plugin you installed to everyone in it. Each person turns it on for themselves. The plugin's files are kept in the project's repository, in `plugins/`. **Update in this project…** and **Remove from this project…** are in the same place.

When somebody changes a project's plugin, it goes off for everyone until they turn it on again.

## Write your own

See [Writing plugins](writing-plugins.md).
