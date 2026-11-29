export const ticketSources=['web','android','desktop','telegram','vk','phone','email','messenger','in_person'] as const;
export const manualTicketSources=['phone','email','messenger','in_person'] as const;
export const ticketSourceLabels:Record<string,string>={web:'Сайт',android:'Приложение',desktop:'Рабочий стол',telegram:'Telegram',vk:'ВКонтакте',phone:'Телефон',email:'Электронная почта',messenger:'Мессенджер',in_person:'Лично'};
