import { start } from "./app";

start().catch((err) => {
  console.error(err);
  const root = document.getElementById("app");
  if (root) {
    root.textContent = "Earmail failed to start. Try refreshing the page.";
  }
});
