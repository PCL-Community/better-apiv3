import "@primer/primitives/dist/css/functional/size/radius.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/typography/typography.css";
import "@/views/globals.css";

import { createRoot } from "react-dom/client";
import Console from "@/client/console";

createRoot(document.getElementById("root")!).render(<Console />);
