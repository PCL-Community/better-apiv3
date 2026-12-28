import type { AnnouncementState, AutomationPlan } from "@/infrastructure/db/schema";
import { randomUUID } from "node:crypto";

export const owner = "local-preview-owner";
export const organizationId = "16d04f6f-4f9e-49ca-8d89-477499a919ab";
export const projectId = "762627b2-f2e7-46d9-82c8-0023f15dc0c2";
export const toolkitId = "7ca27841-0478-4ff3-b506-4c5a33b7e7ab";
export const tenant = { organizationId, projectId };

const now = Date.now();
export const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000);
export const daysAgo = (days: number) => hoursAgo(days * 24);
export const stamp = (days: number) => ({ createdAt: daysAgo(days), updatedAt: daysAgo(days) });

export function audit(
    action: string,
    targetType: string,
    targetId: string,
    createdAt: Date,
    metadata: Record<string, unknown>,
    actorUserId: string | null = owner,
) {
    return {
        organizationId,
        requestId: randomUUID(),
        actorUserId,
        action,
        targetType,
        targetId,
        metadata,
        createdAt,
    };
}

export const members = [
    [owner, "林澈", "owner", "lin"],
    ["preview-wei", "魏子晴", "maintainer", "wei"],
    ["preview-jun", "Jun He", "maintainer", "jun"],
    ["preview-zhou", "周宁", "editor", "zhou"],
    ["preview-jiang", "江雨森", "editor", "jiang"],
    ["preview-alex", "Alex Chen", "viewer", "alex"],
    ["preview-fang", "方禾", "viewer", "fang"],
] as const;

export const accessRules = [
    { kind: "github_org", githubOrgSlug: "pcl-preview", role: "viewer" },
    {
        kind: "github_team",
        githubOrgSlug: "pcl-preview",
        githubTeamSlug: "release",
        role: "maintainer",
    },
    {
        kind: "github_team",
        githubOrgSlug: "pcl-preview",
        githubTeamSlug: "translation",
        role: "editor",
    },
    { kind: "github_user", githubUserId: "9042000006", role: "viewer", enabled: false },
] as const;

export const targets = [
    ["windows", "x64", "portable", "Windows x64 便携版"],
    ["windows", "arm64", "portable", "Windows ARM64 便携版"],
    ["macos", "universal", "macos-app", "macOS 通用版"],
    ["linux", "x64", "tar-gz", "Linux x64 压缩包"],
    ["linux", "arm64", "tar-gz", "Linux ARM64 压缩包"],
    ["linux", "x64", "deb", "Debian 与 Ubuntu x64"],
    ["linux", "arm64", "deb", "Debian 与 Ubuntu ARM64"],
    ["linux", "x64", "rpm", "Fedora x64"],
    ["linux", "arm64", "rpm", "Fedora ARM64"],
] as const;

export const mirrors = [
    {
        name: "上海主站",
        slug: "sh",
        groupName: "cn-east",
        required: true,
        enabled: true,
    },
    {
        name: "广州下载镜像",
        slug: "gz",
        groupName: "cn-south",
        required: false,
        enabled: true,
    },
    {
        name: "新加坡亚太节点",
        slug: "sg",
        groupName: "apac",
        required: false,
        enabled: true,
    },
    {
        name: "法兰克福备用节点",
        slug: "de",
        groupName: "europe",
        required: false,
        enabled: false,
    },
];

export const services = [
    { slug: "login", name: "账号认证", critical: true, staleAfterSeconds: 90 },
    { slug: "updates", name: "更新检查", critical: true, staleAfterSeconds: 90 },
    { slug: "packages", name: "软件包下载", critical: true, staleAfterSeconds: 120 },
    { slug: "avatars", name: "头像缓存", maintenance: true, staleAfterSeconds: 300 },
    { slug: "search", name: "资源搜索", staleAfterSeconds: 120 },
];

type Announcement = {
    state: AnnouncementState;
    daysAgo: number;
    pinned?: boolean;
    startsInHours?: number;
    endsInHours?: number;
    scopeChannels?: string[];
    scopePlatforms?: string[];
    scopePackages?: string[];
    translations: Record<string, [title: string, body: string]> & { "zh-CN": [string, string] };
};

export const announcements: Announcement[] = [
    {
        state: "published",
        daysAgo: 2,
        pinned: true,
        scopeChannels: ["stable"],
        translations: {
            "zh-CN": [
                "PCL CE 2.12 已发布，支持系统代理和离线启动",
                "更新后，启动器会自动读取系统代理设置。已经验证过的游戏版本可以在断网时直接启动。\n\n请在**设置 → 启动器 → 更新**中检查版本。",
            ],
            "en-US": [
                "PCL CE 2.12 is available",
                "The launcher now picks up system proxy settings and starts verified game versions offline.",
            ],
            "zh-TW": ["PCL CE 2.12 已發布", "啟動器現在支援系統代理與離線啟動。"],
            "ja-JP": [
                "PCL CE 2.12 を公開しました",
                "システムプロキシとオフライン起動に対応しました。",
            ],
        },
    },
    {
        state: "draft",
        daysAgo: 0.35,
        scopeChannels: ["beta"],
        scopePlatforms: ["linux"],
        scopePackages: ["deb", "rpm"],
        translations: {
            "zh-CN": [
                "邀请测试 Linux 版的自动更新",
                "我们正在测试 **Debian、Ubuntu 和 Fedora** 的更新流程。请在测试频道中安装最新版本，检查软件包管理器能否识别更新。",
            ],
            "en-US": [
                "Testing automatic updates on Linux",
                "Try updating from the beta channel on Debian, Ubuntu, or Fedora.",
            ],
        },
    },
    {
        state: "published",
        daysAgo: 1.2,
        startsInHours: 5,
        endsInHours: 11,
        translations: {
            "zh-CN": [
                "广州下载镜像将进行例行维护",
                "维护期间，下载会自动切换到上海节点。已经开始的任务可以继续，下载速度可能短暂下降。",
            ],
            "en-US": [
                "Scheduled maintenance for the Guangzhou mirror",
                "Downloads will use the Shanghai mirror during maintenance.",
            ],
        },
    },
    {
        state: "published",
        daysAgo: 13,
        translations: {
            "zh-CN": [
                "如何迁移旧版启动器中的游戏目录",
                "打开**设置 → 游戏目录**，选择旧版启动器的游戏文件夹。扫描完成后，已有的存档、模组和资源包都会保留。",
            ],
            "en-US": [
                "Import your existing game directory",
                "Choose your old game directory in Settings. The launcher keeps saves, mods and resource packs.",
            ],
        },
    },
    {
        state: "archived",
        daysAgo: 28,
        endsInHours: -15 * 24,
        translations: {
            "zh-CN": [
                "2.11 测试反馈已收集完毕",
                "感谢参与测试。安装失败和深色模式下文字对比度不足的问题已在稳定版中修复。",
            ],
            "en-US": [
                "The 2.11 beta has concluded",
                "Thank you for testing. Two frequently reported issues are fixed in the stable release.",
            ],
        },
    },
];

export const source = {
    repository: "pcl-preview/launcher",
    repositoryId: 9042000011,
    ref: "main",
    workflow: "release.yml",
    reusableWorkflows: ["package.yml"],
};

export const versionPointers = {
    versionFile: "metadata.json",
    basePointer: "/version/base",
    codePointer: "/version/code",
};

export const baseline = { base: "2.12.0", code: 2412 };

export const drafts = [
    {
        channel: "stable",
        version: "2.12.1",
        hoursAgo: 0.2,
        translations: {
            "zh-CN":
                "### 修复\n\n- 修复离线模式下首次启动时出现的重复提示。\n- 修复部分 Windows 设备无法恢复下载的问题。",
            "en-US":
                "### Fixes\n\n- Removed duplicate prompts when launching offline.\n- Fixed download resumption on Windows.",
        },
    },
    {
        channel: "beta",
        version: "2.13.0-beta.3",
        hoursAgo: 8,
        translations: {
            "zh-CN": "### 测试内容\n\n新增模组更新记录，可在版本设置中查看本次更新的依赖变化。",
        },
    },
] as const;

export type Version = {
    state: Extract<AutomationPlan["state"], "published" | "cancelled" | "failed" | "building">;
    hoursAgo: number;
    current?: boolean;
    change: string;
    changeEn: string;
} & (
    | { channel: "stable" | "beta"; version: string; versionCode: number }
    | { channel: "nightly"; commit: string }
);

export const versions: Version[] = [
    {
        channel: "stable",
        version: "2.11.0",
        versionCode: 2404,
        state: "published",
        hoursAgo: 1011,
        change: "新增游戏目录迁移向导。",
        changeEn: "Import existing game directories with a new wizard.",
    },
    {
        channel: "stable",
        version: "2.11.1",
        versionCode: 2405,
        state: "published",
        hoursAgo: 692,
        change: "修复深色模式下的文字对比度和部分模组无法安装的问题。",
        changeEn: "Fixed low contrast in dark mode and a mod installation issue.",
    },
    {
        channel: "beta",
        version: "2.12.0-beta.1",
        versionCode: 2406,
        state: "cancelled",
        hoursAgo: 389,
        change: "测试新的代理检测逻辑。",
        changeEn: "Test automatic proxy detection.",
    },
    {
        channel: "beta",
        version: "2.12.0-beta.2",
        versionCode: 2407,
        state: "published",
        hoursAgo: 271,
        change: "改进系统代理识别和错误提示。",
        changeEn: "Improved system proxy detection and error messages.",
    },
    {
        channel: "nightly",
        commit: "35ce84257e078210466dc25c8ae3f1ec4d1c2662",
        state: "published",
        hoursAgo: 143,
        change: "优化版本列表滚动性能。",
        changeEn: "Improved scrolling performance in the versions list.",
    },
    {
        channel: "nightly",
        commit: "e5db4dcc4263e4a10a72abad242bb3d2839bf219",
        state: "published",
        hoursAgo: 119,
        change: "改进离线启动时的文件检查。",
        changeEn: "Improved file checks for offline startup.",
    },
    {
        channel: "nightly",
        commit: "89579f7022ac267b5d636c5f27b188ee4e6463bd",
        state: "published",
        hoursAgo: 95,
        change: "修复下载地址切换后的进度显示。",
        changeEn: "Fixed progress display after switching mirrors.",
    },
    {
        channel: "beta",
        version: "2.12.0-beta.3",
        versionCode: 2411,
        state: "published",
        hoursAgo: 74,
        change: "更新自动重试策略，减少网络抖动造成的下载中断。",
        changeEn: "Improved recovery from intermittent network failures.",
    },
    {
        channel: "stable",
        version: "2.12.0",
        versionCode: 2412,
        state: "published",
        hoursAgo: 49,
        current: true,
        change: "启动器现在能自动识别系统代理，在离线状态下也能启动已经验证过的游戏版本。",
        changeEn:
            "The launcher now detects system proxies and supports offline startup for verified game versions.",
    },
    {
        channel: "nightly",
        commit: "4ebb323c4b27e7a3de0e967fe9fe9a66bfa0d0c5",
        state: "published",
        hoursAgo: 25,
        current: true,
        change: "新增模组文件冲突检测。",
        changeEn: "Added conflict detection for mod files.",
    },
    {
        channel: "beta",
        version: "2.13.0-beta.1",
        versionCode: 2414,
        state: "published",
        hoursAgo: 19,
        current: true,
        change: "支持按加载器筛选模组，优化版本切换体验。",
        changeEn: "Filter mods by loader and switch game versions more quickly.",
    },
    {
        channel: "beta",
        version: "2.13.0-beta.2",
        versionCode: 2415,
        state: "failed",
        hoursAgo: 3.5,
        change: "修复部分整合包导入不完整的问题。",
        changeEn: "Fixed incomplete modpack imports.",
    },
    {
        channel: "nightly",
        commit: "60a993c85f634877025210d6d76c9355e7736906",
        state: "building",
        hoursAgo: 0.18,
        change: "测试新的资源下载调度方式。",
        changeEn: "Test the new resource download scheduler.",
    },
];
