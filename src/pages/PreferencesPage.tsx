// Preferences: settings for the signed-in user only, as opposed to Settings, which are the
// organization's and belong to administrators.

import { Card, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { Monitor, Moon, Sun } from "lucide-react";
import { PageHeader } from "../components/common";
import { type ThemeChoice, useTheme } from "../lib/theme";

function AppearanceCard() {
  const { theme, setTheme } = useTheme();
  return (
    <Card>
      <Card.Header>
        <Card.Title>Appearance</Card.Title>
        <Card.Description>
          Your theme on this computer. Others who sign in here keep their own. The sun and moon button in the
          sidebar switches it too.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        <ToggleButtonGroup
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[theme]}
          onSelectionChange={(keys) => {
            const [next] = [...keys];
            if (next) setTheme(String(next) as ThemeChoice);
          }}
          aria-label="Theme"
        >
          <ToggleButton id="light">
            <Sun className="size-4" /> Light
          </ToggleButton>
          <ToggleButton id="dark">
            <Moon className="size-4" /> Dark
          </ToggleButton>
          <ToggleButton id="system">
            <Monitor className="size-4" /> System
          </ToggleButton>
        </ToggleButtonGroup>
      </Card.Content>
    </Card>
  );
}

export function PreferencesPage() {
  return (
    <>
      <PageHeader title="Preferences" description="Settings for you alone. They don't change anything for anyone else." />
      <div className="flex max-w-xl flex-col gap-6">
        <AppearanceCard />
      </div>
    </>
  );
}
