import { lazy, Suspense, useMemo } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { useStatus } from "@/lib/api";
import { detectLocale, I18nContext, makeT } from "@/lib/i18n";
import { storedTheme, useApplyTheme } from "@/lib/theme";
import { Shell } from "@/components/Shell";
import { Button, Spinner } from "@/components/ui";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { LoginPage, SetupPage } from "@/pages/Auth";
import { SettingsIndex, SettingsLayout } from "@/pages/settings/Layout";
import { AboutPage, AppearancePage, ProfilePage, SecurityPage } from "@/pages/settings/Account";

const MailPage = lazy(() => import("@/pages/mail/MailPage").then((m) => ({ default: m.MailPage })));
const MailboxesPage = lazy(() => import("@/pages/settings/Mailboxes").then((m) => ({ default: m.MailboxesPage })));
const MailPrefsPage = lazy(() => import("@/pages/settings/MailPrefs").then((m) => ({ default: m.MailPrefsPage })));
const ContactsPage = lazy(() => import("@/pages/contacts/ContactsPage").then((m) => ({ default: m.ContactsPage })));
const CalendarPage = lazy(() => import("@/pages/calendar/CalendarPage").then((m) => ({ default: m.CalendarPage })));
const TasksPage = lazy(() => import("@/pages/tasks/TasksPage").then((m) => ({ default: m.TasksPage })));
const TodayPage = lazy(() => import("@/pages/today/TodayPage").then((m) => ({ default: m.TodayPage })));
const NewslettersPage = lazy(() => import("@/pages/mail/NewslettersPage").then((m) => ({ default: m.NewslettersPage })));
const RulesPage = lazy(() => import("@/pages/settings/Rules").then((m) => ({ default: m.RulesPage })));
const DavPage = lazy(() => import("@/pages/settings/Dav").then((m) => ({ default: m.DavPage })));
const FilesPage = lazy(() => import("@/pages/settings/Files").then((m) => ({ default: m.FilesPage })));
const ClaudePage = lazy(() => import("@/pages/claude/ClaudePage").then((m) => ({ default: m.ClaudePage })));
const ClaudeSettingsPage = lazy(() => import("@/pages/settings/Claude").then((m) => ({ default: m.ClaudeSettingsPage })));
const NavigationPage = lazy(() => import("@/pages/settings/Navigation").then((m) => ({ default: m.NavigationPage })));
const RemotePage = lazy(() => import("@/pages/settings/Remote").then((m) => ({ default: m.RemotePage })));
const OAuthConsentPage = lazy(() => import("@/pages/OAuthConsent").then((m) => ({ default: m.OAuthConsentPage })));
const UsersPage = lazy(() => import("@/pages/settings/Admin").then((m) => ({ default: m.UsersPage })));

export function App() {
  const status = useStatus();
  const user = status.data?.user;
  const locale = user?.locale ?? detectLocale();
  useApplyTheme(user?.theme ?? storedTheme());
  const i18n = useMemo(() => ({ locale, t: makeT(locale) }), [locale]);

  // Keep <html lang> in sync for screen readers and hyphenation.
  if (typeof document !== "undefined") document.documentElement.lang = locale;

  let content;
  if (status.isLoading) {
    content = (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (status.isError || !status.data) {
    content = (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-muted">{i18n.t("error.generic")}</p>
        <Button onClick={() => status.refetch()}>{i18n.t("common.retry")}</Button>
      </div>
    );
  } else if (status.data.needsSetup) {
    content = <SetupPage />;
  } else if (!user) {
    content = <LoginPage />;
  } else {
    content = (
      <Suspense
        fallback={
          <div className="flex min-h-[50vh] items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <Routes>
          <Route path="oauth/authorize" element={<OAuthConsentPage />} />
          <Route element={<Shell />}>
            <Route index element={<MailPage />} />
            <Route path="m/*" element={<MailPage />} />
            <Route path="mailboxes" element={<MailPage />} />
            <Route path="contacts" element={<ContactsPage />} />
            <Route path="contacts/:id" element={<ContactsPage />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route path="tasks" element={<TasksPage />} />
            <Route path="today" element={<TodayPage />} />
            <Route path="claude" element={<ClaudePage />} />
            <Route path="claude/:id" element={<ClaudePage />} />
            <Route path="newsletters" element={<NewslettersPage />} />
            <Route path="settings" element={<SettingsLayout />}>
              <Route index element={<SettingsIndex />} />
              <Route path="profile" element={<ProfilePage />} />
              <Route path="appearance" element={<AppearancePage />} />
              <Route path="mailboxes" element={<MailboxesPage />} />
              <Route path="mail" element={<MailPrefsPage />} />
              <Route path="navigation" element={<NavigationPage />} />
              <Route path="dav" element={<DavPage />} />
              <Route path="files" element={<FilesPage />} />
              <Route path="rules" element={<RulesPage />} />
              <Route path="claude" element={<ClaudeSettingsPage />} />
              <Route path="remote" element={<RemotePage />} />
              <Route path="security" element={<SecurityPage />} />
              <Route path="about" element={<AboutPage />} />
              {user.role === "admin" && <Route path="users" element={<UsersPage />} />}
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    );
  }

  return (
    <I18nContext.Provider value={i18n}>
      <BrowserRouter>
        <ErrorBoundary>{content}</ErrorBoundary>
      </BrowserRouter>
    </I18nContext.Provider>
  );
}
