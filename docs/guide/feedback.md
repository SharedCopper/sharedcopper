# Sending feedback

Tell the people who run your SharedCopper server about a bug, an idea, or a question, with screenshots and pointers to
exactly what you mean.

## Send feedback

When you're signed in, **Feedback** is at the top right of every page: in the editor's toolbar, and next to your
account button everywhere else.

1. Choose **Bug**, **Idea**, **Question**, or **Other**, and write your message (up to 5,000 characters).
2. Add what helps (all optional):
   - **Add screenshot** (up to three): the dialog steps aside and SharedCopper takes a picture of the window, board
     and schematic included. No browser permission prompt, so it works on phones too. Before you add it, drag to draw
     boxes: **Highlight** outlines something; **Black out** fills it with black. The black boxes are drawn into the
     image in your browser, so what they cover is never sent.
   - **Point at something** (up to ten): click what you mean. On the board, that's the item under the pointer (its
     reference, net, layer, and position go with your feedback); on the schematic, the symbol or item there (its
     reference, value, net, sheet, and position); anywhere else, the button, link, or heading you clicked. Clicks only
     pick things here; nothing else happens. Press `Esc` or select **Done** when you're finished. Screenshots you
     take afterwards show a numbered marker on each thing you picked.
3. Choose the **Details to include**. Each one is a switch, and **Show what's sent** shows exactly what goes with it
   (the file has no preview):
   - **App and page**: SharedCopper's version, the page's title, and the open document's IDs.
   - **Browser and device**: your browser, system, screen and window size, language, and time zone.
   - **Graphics**: whether WebGPU works, the renderer in use, and your GPU.
   - **Recent errors**: the last errors the page logged (up to 20).
   - **Live session** (in the editor): the connection, how many people are there, and the sizes of recent edits, not
     what they changed.
   - **A copy of this board file** or **A copy of this project (zip)** (in the editor): off by default.
4. Select **Send**. You get a reference for your feedback.

The server's admins see your feedback with your name, email, and the page you sent it from.

### A copy for the SharedCopper developers

If the server allows it, you can also turn on **Also send a copy to the SharedCopper developers**. The copy goes to
sharedcopper.com with your message, what you included (a file over 10 MB stays on your server), and your server's
and page's addresses. Your name isn't in it. Your email is only if you also turn on **Let the developers reply to me
(sends my email)**, so they can answer you.

## Read feedback (server admins)

Server admins find **Feedback received** in their account menu (`/admin/feedback`). It lists the feedback sent to the
server, newest first; filter it by **New**, **Read**, **Done**, or **All**. Opening a new one marks it read. It
shows the message, who sent it and from which page, the screenshots (select one for full size), what they pointed at
(**Show on the board** opens the board zoomed to that item, with it selected), the details they included, the
attached file, and whether a copy went to the SharedCopper developers. Set **Done** once it's handled.

Problem reports from the SolidWorks add-in are listed here too, under the tool's name on its board. They hold the
SolidWorks, add-in, and Windows versions, the failures, and the add-in's log (the attached `.zip`).

To stop offering the copy for the developers on your server, see `FEEDBACK_UPSTREAM_URL` in
[Running SharedCopper as a service](../deploy.md#feedback).
