import "./app.css";
import { render } from "@solidjs/web";
import { App } from "./App";

// Cleared once the first ready screen has painted; see app.css.
document.documentElement.setAttribute("data-booting", "");
const root = document.getElementById("root");
if (root) render(() => <App />, root);
