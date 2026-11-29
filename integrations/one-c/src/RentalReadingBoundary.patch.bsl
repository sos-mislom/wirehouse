#Удаление
	Запрос.УстановитьПараметр("КонецПериода", ОкончаниеПериода);
#КонецУдаления
#Вставка
	// Only the unsaved Wirehouse individual reading constructor opts in.
	// Calendar-date metadata truncates time; vendor validation already uses
	// the inclusive end of this SAME day. No native agreement is backdated.
	WH_КонецПериода = ОкончаниеПериода;
	WH_ГраницаВключена = Ложь;
	Если ДополнительныеСвойства.Свойство("WH_RentalReadingEndOfDay", WH_ГраницаВключена) Тогда
		Если WH_ГраницаВключена = Истина Тогда
			WH_КонецПериода = КонецДня(ОкончаниеПериода);
		КонецЕсли;
	КонецЕсли;
	Запрос.УстановитьПараметр("КонецПериода", WH_КонецПериода);
#КонецВставки
