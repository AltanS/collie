import { Icon } from "@/components/icons/icon";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useLocale } from "@/hooks/use-locale";
import { t } from "@/lib/i18n";
import { setTabNameFirst, useTabNameFirst } from "@/lib/tab-name-first";

export function TabNameFirstControl() {
  useLocale();
  const on = useTabNameFirst();

  return (
    <Card className="gap-0 py-0">
      <div className="flex items-center justify-between gap-4 p-4">
        <div className="flex min-w-0 items-start gap-3">
          <Icon name="edit" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="font-medium">{t("settings.tabNameFirst.title")}</div>
            <p className="text-sm text-muted-foreground">{t("settings.tabNameFirst.hint")}</p>
          </div>
        </div>
        <Switch checked={on} onCheckedChange={setTabNameFirst} aria-label={t("settings.tabNameFirst.title")} />
      </div>
    </Card>
  );
}
