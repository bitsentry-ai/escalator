import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  DiagnosticsScreen,
  type DiagnosticsClient,
} from "@bitsentry-escalator/features/ui";
import type { LocalAuthClient, LocalUser } from "../../auth/auth-client.js";
export function DiagnosticsRoute({
  client,
  user,
}: {
  client: LocalAuthClient;
  user: LocalUser;
}) {
  const { t } = useTranslation("escalator");
  const diagnostics = useMemo<DiagnosticsClient>(
    () => ({
      report: () => client.query("diagnostics.report"),
      sharing: () => client.query("diagnostics.sharing"),
    }),
    [client],
  );
  return (
    <DiagnosticsScreen key={user.id} client={diagnostics} t={(key) => t(key)} />
  );
}
