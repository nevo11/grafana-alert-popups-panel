import { PanelPlugin } from '@grafana/data';
import { AlertPopupsPanel } from './components/AlertPopupsPanel';
import { AlertPopupsOptions } from './types';

export const plugin = new PanelPlugin<AlertPopupsOptions>(AlertPopupsPanel).setPanelOptions((builder) =>
  builder
    .addNumberInput({
      path: 'pollIntervalSeconds',
      name: 'Check every (seconds)',
      description: 'How often to check Grafana for firing alerts. Minimum 5.',
      defaultValue: 15,
      settings: { min: 5, integer: true },
      category: ['Alerts'],
    })
    .addTextInput({
      path: 'labelFilter',
      name: 'Label filter',
      description:
        'Optional. Only watch alerts matching these labels, comma separated, e.g. severity="critical", team=~"db.*"',
      defaultValue: '',
      category: ['Alerts'],
    })
    .addBooleanSwitch({
      path: 'notifyOnLoad',
      name: 'Pop up alerts already firing on load',
      description: 'Off: only alerts that start firing after the dashboard opens get a popup.',
      defaultValue: false,
      category: ['Popups'],
    })
    .addBooleanSwitch({
      path: 'notifyResolved',
      name: 'Pop up when an alert resolves',
      defaultValue: true,
      category: ['Popups'],
    })
    .addSelect({
      path: 'position',
      name: 'Position',
      defaultValue: 'bottom-right',
      settings: {
        options: [
          { value: 'top-left', label: 'Top left' },
          { value: 'top-center', label: 'Top center' },
          { value: 'top-right', label: 'Top right' },
          { value: 'bottom-left', label: 'Bottom left' },
          { value: 'bottom-center', label: 'Bottom center' },
          { value: 'bottom-right', label: 'Bottom right' },
        ],
      },
      category: ['Popups'],
    })
    .addNumberInput({
      path: 'toastDurationSeconds',
      name: 'Popup duration (seconds)',
      description: '0 keeps the popup on screen until it is closed.',
      defaultValue: 8,
      settings: { min: 0, integer: true },
      category: ['Popups'],
    })
    .addBooleanSwitch({
      path: 'richColors',
      name: 'Colored popups',
      description: 'Red for critical, orange for warning, blue for info, green for resolved.',
      defaultValue: true,
      category: ['Popups'],
    })
    .addBooleanSwitch({
      path: 'showList',
      name: 'Show firing alerts list in panel',
      defaultValue: true,
      category: ['Panel'],
    })
);
