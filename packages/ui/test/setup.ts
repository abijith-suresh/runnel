import { cleanup } from "@solidjs/testing-library";
import { afterEach } from "vitest";

// jsdom has no layout; Kobalte's scroll lock calls scrollTo when a dialog opens.
window.scrollTo = () => {};

afterEach(cleanup);
