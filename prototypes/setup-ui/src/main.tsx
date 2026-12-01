import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/martian-mono";
import "./styles.css";
import { render } from "@solidjs/web";
import { App } from "./App";

const root = document.getElementById("root");
if (root) render(() => <App />, root);
