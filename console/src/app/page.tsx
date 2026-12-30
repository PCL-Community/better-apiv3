"use client";

import dynamic from "next/dynamic";

const Console = dynamic(() => import("@/client/console"), { ssr: false });

export default function Page() {
    return <Console />;
}
