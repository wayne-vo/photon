import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, KeyRound, Trash2, Zap, PenLine } from "lucide-react";
import { api } from "@/lib/api";
import { useAiSettings, type AiConfig, type AiSettings } from "@/lib/ai";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { toast } from "@/components/Toast";
import { AutomationsSection } from "./Automations";
import { askConfirm } from "@/components/Prompt";
import { Button, Card, Input, Notice, PageHeader, Section, Segmented, Spinner, Toggle } from "@/components/ui";

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold">{title}</div>
        {hint && <div className="mt-0.5 text-[13px] text-subtle">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

const FEATURE_KEY: Record<string, MessageKey> = {
  summary: "ai.feature.summary",
  triage: "ai.feature.triage",
  draft: "ai.feature.draft",
  rewrite: "ai.feature.rewrite",
  translate: "ai.feature.translate",
  assistant: "ai.feature.assistant",
  rules: "ai.feature.rules",
  test: "ai.feature.test",
  paperless: "ai.feature.paperless",
};

export function ClaudeSettingsPage() {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const s = useAiSettings();
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [about, setAbout] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const cfg = s.data?.config;
  const models = useQuery({
    queryKey: ["ai", "models", s.data?.keyHint, s.data?.shared],
    queryFn: () => api<{ id: string; name: string }[]>("/ai/models"),
    enabled: !!s.data?.configured,
    staleTime: 3600_000,
    retry: false,
  });
  const usage = useQuery({
    queryKey: ["ai", "usage"],
    queryFn: () => api<{ model: string; feature: string; input: number; output: number; calls: number }[]>("/ai/usage"),
    enabled: !!s.data?.configured,
  });
  useEffect(() => {
    if (cfg && about === null) setAbout(cfg.about);
  }, [cfg, about]);

  const save = async (body: { config?: Partial<AiConfig>; key?: string | null }) => {
    const r = await api<AiSettings>("/ai/settings", { method: "PATCH", body });
    qc.setQueryData(["ai", "settings"], r);
    return r;
  };
  const setCfg = (patch: Partial<AiConfig>) => {
    if (!s.data) return;
    qc.setQueryData<AiSettings>(["ai", "settings"], { ...s.data, config: { ...s.data.config, ...patch } });
    void save({ config: patch }).catch((e) => {
      toast({ text: errorMessage(t, e), tone: "danger" });
      void qc.invalidateQueries({ queryKey: ["ai", "settings"] });
    });
  };
  const saveKey = async () => {
    setSaving(true);
    try {
      await save({ key: key.trim() });
      setKey("");
      toast({ text: t("ai.keySaved") });
      void qc.invalidateQueries({ queryKey: ["ai", "models"] });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setSaving(false);
    }
  };
  const test = async (tier: "fast" | "smart") => {
    setTesting(tier);
    try {
      await api("/ai/test", { body: { tier } });
      toast({ text: t("ai.testOk", { model: tier === "fast" ? cfg!.fast : cfg!.smart }) });
      void usage.refetch();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setTesting(null);
    }
  };

  if (s.isLoading || !s.data || !cfg) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  const list = models.data ?? [];
  const modelSelect = (tier: "fast" | "smart") => {
    const value = cfg[tier];
    const options = list.some((m) => m.id === value) ? list : [{ id: value, name: value }, ...list];
    return models.isError || !s.data!.configured ? (
      <Input value={value} onChange={(e) => setCfg({ [tier]: e.target.value })} className="h-9 w-[220px]" />
    ) : (
      <select
        value={value}
        onChange={(e) => setCfg({ [tier]: e.target.value })}
        className="h-9 max-w-[240px] rounded-xl border border-line bg-surface-2 px-2.5 text-[14px] font-semibold outline-none focus:border-accent"
      >
        {options.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    );
  };
  const nf = new Intl.NumberFormat(locale);
  const totals = (usage.data ?? []).reduce((a, r) => ({ input: a.input + r.input, output: a.output + r.output, calls: a.calls + r.calls }), { input: 0, output: 0, calls: 0 });

  return (
    <div className="space-y-8">
      <PageHeader title={t("settings.claude")} subtitle={t("ai.settings.intro")} />

      <Section title={t("ai.settings.key")} description={t("ai.settings.keyIntro")}>
        <Card className="space-y-3 p-4">
          {s.data.own ? (
            <div className="flex items-center gap-3">
              <span className="inline-flex size-9 items-center justify-center rounded-xl bg-success-soft text-success">
                <KeyRound className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold">{t("ai.keyActive")}</div>
                <div className="truncate font-mono text-[12.5px] text-subtle">{s.data.keyHint}</div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 className="size-3.5" />}
                onClick={async () => {
                  if (!(await askConfirm({ title: t("ai.keyRemove"), text: t("ai.keyRemoveText"), confirm: t("common.remove"), danger: true }))) return;
                  await save({ key: null }).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
                }}
              >
                {t("common.remove")}
              </Button>
            </div>
          ) : s.data.shared ? (
            <Notice tone="success">{t("ai.keyShared")}</Notice>
          ) : null}
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (key.trim()) void saveKey();
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={s.data.own ? t("ai.keyReplace") : "sk-ant-…"}
              className="min-w-[220px] flex-1 font-mono"
            />
            <Button type="submit" variant="primary" loading={saving} disabled={!key.trim()}>
              {t("ai.keySave")}
            </Button>
          </form>
          <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-[13px] font-semibold text-accent">
            {t("ai.keyWhere")} <ExternalLink className="size-3.5" />
          </a>
        </Card>
      </Section>

      {s.data.configured && (
        <>
          <Section title={t("ai.settings.models")} description={t("ai.settings.modelsIntro")}>
            <Card className="divide-y divide-line">
              <Row title={t("ai.settings.enabled")} hint={t("ai.settings.enabledHint")}>
                <Toggle checked={cfg.enabled} onChange={(v) => setCfg({ enabled: v })} />
              </Row>
              <Row title={t("ai.model.fast")} hint={t("ai.model.fastHint")}>
                <div className="flex items-center gap-2">
                  {modelSelect("fast")}
                  <Button size="sm" variant="ghost" icon={<Zap className="size-3.5" />} loading={testing === "fast"} onClick={() => void test("fast")}>
                    {t("ai.test")}
                  </Button>
                </div>
              </Row>
              <Row title={t("ai.model.smart")} hint={t("ai.model.smartHint")}>
                <div className="flex items-center gap-2">
                  {modelSelect("smart")}
                  <Button size="sm" variant="ghost" icon={<PenLine className="size-3.5" />} loading={testing === "smart"} onClick={() => void test("smart")}>
                    {t("ai.test")}
                  </Button>
                </div>
              </Row>
            </Card>
          </Section>

          <Section title={t("ai.settings.features")}>
            <Card className="divide-y divide-line">
              <Row title={t("ai.settings.autoSummary")} hint={t("ai.settings.autoSummaryHint")}>
                <Segmented
                  value={cfg.autoSummary}
                  onChange={(v) => setCfg({ autoSummary: v })}
                  options={[
                    { value: "off", label: t("ai.auto.off") },
                    { value: "long", label: t("ai.auto.long") },
                    { value: "always", label: t("ai.auto.always") },
                  ]}
                />
              </Row>
              <Row title={t("ai.settings.replyIdeas")} hint={t("ai.settings.replyIdeasHint")}>
                <Toggle checked={cfg.replyIdeas} onChange={(v) => setCfg({ replyIdeas: v })} />
              </Row>
            </Card>
          </Section>

          <AutomationsSection />

          <Section title={t("ai.settings.personal")} description={t("ai.settings.personalIntro")}>
            <Card className="divide-y divide-line">
              <div className="space-y-2 p-4">
                <textarea
                  value={about ?? ""}
                  onChange={(e) => setAbout(e.target.value)}
                  onBlur={() => about !== null && about !== cfg.about && setCfg({ about })}
                  rows={5}
                  maxLength={4000}
                  placeholder={t("ai.settings.aboutPlaceholder")}
                  className="w-full rounded-xl border border-line bg-surface-2 px-3.5 py-2.5 text-[15px] outline-none focus:border-accent"
                />
              </div>
              <Row title={t("ai.settings.tone")} hint={t("ai.settings.toneHint")}>
                <Segmented
                  value={cfg.tone}
                  onChange={(v) => setCfg({ tone: v })}
                  options={[
                    { value: "auto", label: t("ai.tone.auto") },
                    { value: "du", label: "Du" },
                    { value: "sie", label: "Sie" },
                  ]}
                />
              </Row>
              <Row title={t("ai.settings.language")} hint={t("ai.settings.languageHint")}>
                <Segmented
                  value={cfg.language}
                  onChange={(v) => setCfg({ language: v })}
                  options={[
                    { value: "auto", label: t("ai.tone.auto") },
                    { value: "de", label: "Deutsch" },
                    { value: "en", label: "English" },
                  ]}
                />
              </Row>
            </Card>
          </Section>

          <Section title={t("ai.settings.usage")} description={t("ai.settings.usageIntro")}>
            <Card className="overflow-hidden">
              {!usage.data?.length ? (
                <p className="p-4 text-[14px] text-subtle">{t("ai.usage.none")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[13.5px]">
                    <thead className="bg-surface-2 text-left text-[12px] font-bold tracking-wide text-subtle uppercase">
                      <tr>
                        <th className="px-4 py-2">{t("ai.usage.feature")}</th>
                        <th className="px-4 py-2">{t("ai.usage.model")}</th>
                        <th className="px-4 py-2 text-right">{t("ai.usage.calls")}</th>
                        <th className="px-4 py-2 text-right">{t("ai.usage.in")}</th>
                        <th className="px-4 py-2 text-right">{t("ai.usage.out")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {usage.data.map((r) => (
                        <tr key={`${r.model}-${r.feature}`}>
                          <td className="px-4 py-2 font-semibold">{FEATURE_KEY[r.feature] ? t(FEATURE_KEY[r.feature]) : r.feature}</td>
                          <td className="px-4 py-2 text-muted">{r.model}</td>
                          <td className="px-4 py-2 text-right tabular-nums">{nf.format(r.calls)}</td>
                          <td className="px-4 py-2 text-right tabular-nums">{nf.format(r.input)}</td>
                          <td className="px-4 py-2 text-right tabular-nums">{nf.format(r.output)}</td>
                        </tr>
                      ))}
                      <tr className="bg-surface-2 font-bold">
                        <td className="px-4 py-2" colSpan={2}>
                          {t("ai.usage.total")}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums">{nf.format(totals.calls)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{nf.format(totals.input)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{nf.format(totals.output)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </Section>
        </>
      )}

      <Notice>{t("ai.settings.privacy")}</Notice>
    </div>
  );
}
