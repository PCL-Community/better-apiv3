import "@primer/primitives/dist/css/functional/size/radius.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/typography/typography.css";
import "@/app/globals.css";

import { createRoot } from "react-dom/client";
import Console from "@/app/providers";

createRoot(document.getElementById("root")!).render(<Console />);
