import { expect, test } from "@playwright/test";
import { defaultBeforeEach, pasteText, testMp3Path } from "../test-commands";

test("should highlight words that can't be pronounced", async ({
  page,
  browserName,
}) => {
  await defaultBeforeEach(page, browserName);
  const editor = page.getByTestId("ras-text-input");
  await pasteText(
    editor,
    "This is “42”.\n\nThis is a test.\n\n\nPage 42 again.",
  );
  await page
    .getByTestId("audio-btn-group")
    .getByRole("radio", { name: "File" })
    .click();
  await page.getByTestId("ras-audio-fileselector").setInputFiles(testMp3Path);
  await page.getByTestId("next-step").click();

  const highlights = editor.locator(".g2p-error");
  await expect(highlights).toHaveText(["42", "42"]);

  // Fixing a word clears its highlight and leaves the other one.
  await highlights.first().dblclick();
  await page.keyboard.type("forty two");
  await expect(editor).toContainText("This is “forty two”.");
  await expect(highlights).toHaveText(["42"]);
});
