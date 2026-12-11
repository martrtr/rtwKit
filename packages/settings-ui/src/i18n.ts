import { catalogFromRows, createTranslator } from '@rintawa/ui/i18n';
export { useLocale } from '@rintawa/ui/i18n';

export const messages = catalogFromRows([
  ["AMOLED black", "Чёрная (AMOLED)", "AMOLED-Schwarz", "Noir AMOLED", "Negro AMOLED", "Preto AMOLED", "AMOLED 纯黑", "AMOLED ブラック"],
  ["Appearance", "Оформление", "Erscheinungsbild", "Apparence", "Apariencia", "Aparência", "外观", "外観"],
  ["Language", "Язык", "Sprache", "Langue", "Idioma", "Idioma", "语言", "言語"],
  ["Light", "Светлая", "Hell", "Clair", "Claro", "Claro", "浅色", "ライト"],
  ["No active settings sections.", "Нет доступных разделов настроек.", "Keine aktiven Einstellungsbereiche.", "Aucune rubrique de paramètres active.", "No hay secciones de ajustes activas.", "Nenhuma seção de configurações ativa.", "没有可用的设置分类。", "利用できる設定項目がありません。"],
  ["Reconnect section", "Подключить раздел заново", "Bereich neu verbinden", "Reconnecter la rubrique", "Reconectar sección", "Reconectar seção", "重新连接此分类", "項目に再接続"],
  ["Retry reads", "Загрузить ещё раз", "Erneut laden", "Recharger", "Volver a cargar", "Recarregar", "重新加载", "再読み込み"],
  ["Section unavailable.", "Раздел недоступен.", "Bereich nicht verfügbar.", "Rubrique indisponible.", "Sección no disponible.", "Seção indisponível.", "此分类不可用。", "この項目は利用できません。"],
  ["Settings sections", "Разделы настроек", "Einstellungsbereiche", "Rubriques des paramètres", "Secciones de ajustes", "Seções das configurações", "设置分类", "設定の項目"],
  ["Settings unavailable.", "Настройки недоступны.", "Einstellungen nicht verfügbar.", "Paramètres indisponibles.", "Ajustes no disponibles.", "Configurações indisponíveis.", "设置不可用。", "設定を利用できません。"],
  ["Some settings contributions are invalid or ambiguous.", "Не удалось однозначно определить некоторые разделы настроек.", "Einige Einstellungsbereiche sind ungültig oder mehrdeutig.", "Certaines rubriques sont invalides ou ambiguës.", "Algunas secciones de ajustes son inválidas o ambiguas.", "Algumas seções de configurações são inválidas ou ambíguas.", "部分设置分类无效或存在歧义。", "一部の設定項目が無効か、重複しています。"],
  ["System default", "Язык системы", "Systemsprache", "Langue du système", "Idioma del sistema", "Idioma do sistema", "系统语言", "システムの言語"],
  ["Theme", "Тема", "Design", "Thème", "Tema", "Tema", "主题", "テーマ"],
  ["Use general language", "Как во всей Rintawa", "Wie in Rintawa", "Langue de Rintawa", "Idioma de Rintawa", "Idioma do Rintawa", "跟随 Rintawa 语言", "Rintawa の言語に合わせる"],
]);

export const t = createTranslator(messages);
