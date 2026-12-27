import { catalogFromRows, createTranslator } from '@rintawa/ui/i18n';
export { useLocale } from '@rintawa/ui/i18n';

export const messages = catalogFromRows([
  ["No active views in this world.","В этом мире пока нет доступных экранов.","Keine aktiven Ansichten.","Aucune vue active.","No hay vistas activas.","Nenhuma visualização ativa.","此世界没有可用视图。","このワールドに表示できる画面はありません。"],
  ["Reopen view", "Открыть панель заново", "Ansicht erneut öffnen", "Rouvrir la vue", "Reabrir vista", "Reabrir painel", "重新打开面板", "パネルを開き直す"],
  ["This view closed its channel.", "Эта панель закрыла соединение.", "Diese Ansicht hat ihren Kanal geschlossen.", "Cette vue a fermé son canal.", "Esta vista cerró su canal.", "Este painel fechou seu canal.", "此视图已关闭连接。", "このビューが接続を閉じました。"],
  ["Workspace controls", "Управление рабочей областью", "Steuerung des Arbeitsbereichs", "Commandes de l’espace de travail", "Controles del espacio de trabajo", "Controles da área de trabalho", "工作区控件", "ワークスペース操作"],
  ["World settings", "Настройки мира", "Welteinstellungen", "Paramètres du monde", "Ajustes del mundo", "Configurações do mundo", "世界设置", "ワールド設定"],
  ["Worlds", "Миры", "Welten", "Mondes", "Mundos", "Mundos", "世界", "ワールド"],
]);

export const t = createTranslator(messages);
