&AtServer
Procedure OnCreateAtServer(Cancel, StandardProcessing)
    WH_TransportSecrets.RequireOperator();
    Administrator = IsInRole("WH_ExchangeAdmin") Or IsInRole("ПолныеПрава");
    Items.SettingsPage.Visible = Administrator;
    Available = WH_ExchangeUI.Sources();
    Items.SourceId.ListChoiceMode = True;
    Items.SourceId.ChoiceList.Clear();
    For Each Connection In Available Do
        Name = ?(Connection.DisplayName = "", Connection.SourceId, Connection.DisplayName);
        Items.SourceId.ChoiceList.Add(Connection.SourceId, Name);
    EndDo;
    If Available.Count() > 0 Then
        SourceId = Available[0].SourceId;
        LastValidSourceId = SourceId;
        RefreshAtServer();
    Else
        StatusText = "Подключений пока нет";
        Items.RunNow.Enabled = False;
    EndIf;
    If Administrator Then
        Try
            Schedule = WH_ExchangeUI.ScheduleSettings();
            ScheduleEnabled = Schedule.enabled;
            IntervalSeconds = ?(Schedule.interval < 60, 60, Schedule.interval);
        Except
            ScheduleEnabled = False;
            IntervalSeconds = 60;
        EndTry;
    EndIf;
EndProcedure

&AtClient
Procedure OnOpen(Cancel)
    AttachIdleHandler("PollExchange", 3);
EndProcedure

&AtClient
Procedure OnClose()
    DetachIdleHandler("PollExchange");
EndProcedure

&AtClient
Procedure PollExchange()
    // A selection/edit cannot be replaced by the three-second background poll.
    If SourceId = "" Or SourceId <> LastValidSourceId Then Return; EndIf;
    Try
        RefreshAtServer();
    Except
        StatusText = "Не удалось обновить журнал. Нажмите «Обновить».";
    EndTry;
EndProcedure

&AtClient
Procedure SourceChanged(Item)
    Try
        SelectionChangedAtServer();
    Except
        StatusText = "Не удалось выбрать подключение. Повторите выбор из списка.";
    EndTry;
EndProcedure

&AtServer
Procedure SelectionChangedAtServer()
    Available = WH_ExchangeUI.Sources();
    If Available.Find(SourceId, "SourceId") = Undefined Then
        SourceId = LastValidSourceId;
        StatusText = "Выберите подключение из списка";
        Return;
    EndIf;
    LastValidSourceId = SourceId;
    RefreshAtServer();
EndProcedure

&AtClient
Procedure RunNow(Command)
    Try
        StartAtServer();
        StatusText = "Выполняется обмен";
    Except
        StatusText = "Не удалось запустить обмен. Проверьте подключение.";
    EndTry;
EndProcedure

&AtServer
Procedure StartAtServer()
    ActiveJobId = WH_ExchangeUI.RequestRun(SourceId);
    Items.RunNow.Enabled = False;
EndProcedure

&AtClient
Procedure Refresh(Command)
    Try
        RefreshAtServer();
    Except
        StatusText = "Не удалось обновить журнал. Повторите позже.";
    EndTry;
EndProcedure

&AtClient
Procedure RetryMessage(Command)
    Selected = Items.Messages.CurrentData;
    If Selected = Undefined Then
        StatusText = "Выберите сообщение для повтора";
        Return;
    EndIf;
    If Not Selected.ToSite Then
        StatusText = "Входящее сообщение уже принято";
        Return;
    EndIf;
    Try
        RetryAtServer(Selected.MessageId);
        StatusText = "Выполняется повтор обмена";
    Except
        StatusText = "Повтор пока недоступен. Дождитесь завершения обмена.";
    EndTry;
EndProcedure

&AtServer
Procedure RetryAtServer(MessageId)
    ActiveJobId = WH_ExchangeUI.RetryMessage(SourceId, MessageId);
    Items.RunNow.Enabled = False;
EndProcedure

&AtClient
Procedure SaveSchedule(Command)
    Try
        SaveScheduleAtServer();
        StatusText = "Расписание сохранено";
    Except
        StatusText = "Не удалось сохранить расписание. Проверьте права администратора.";
    EndTry;
EndProcedure

&AtServer
Procedure SaveScheduleAtServer()
    WH_ExchangeUI.EnableSchedule(ScheduleEnabled, IntervalSeconds);
EndProcedure

&AtServer
Procedure RefreshAtServer()
    Available = WH_ExchangeUI.Sources();
    Connection = Available.Find(SourceId, "SourceId");
    If Connection = Undefined Then
        Items.RunNow.Enabled = False;
        StatusText = "Выберите подключение из списка";
        Return;
    EndIf;
    LastValidSourceId = SourceId;
    Items.RunNow.Enabled = Connection.Enabled;
    NativeRuns = WH_ExchangeUI.Journal(SourceId);
    For Each Row In NativeRuns Do
        Row.Status = StatusLabel(Row.Status);
        Row.ErrorCode = ErrorLabel(Row.ErrorCode);
    EndDo;
    NativeMessages = WH_ExchangeUI.MessageJournal(SourceId);
    NativeMessages.Columns.Add("Direction", New TypeDescription("String"));
    For Each Row In NativeMessages Do
        Row.Kind = KindLabel(Row.Kind);
        Row.Status = StatusLabel(Row.Status);
        Row.Direction = ?(Row.ToSite, "На сайт", "В 1С");
    EndDo;
    Hasher = New DataHashing(HashFunction.SHA256);
    Hasher.Append(SourceId);
    Hasher.Append(ValueToStringInternal(NativeRuns));
    Hasher.Append(ValueToStringInternal(NativeMessages));
    Fingerprint = Base64String(Hasher.HashSum);
    // Polling unchanged data must not reset scroll/selection in the journal.
    If Fingerprint <> LastFingerprint Then
        ValueToFormAttribute(NativeRuns, "Runs");
        ValueToFormAttribute(NativeMessages, "Messages");
        LastFingerprint = Fingerprint;
    EndIf;
    If Not Connection.Enabled Then
        StatusText = "Подключение выключено";
    ElsIf NativeRuns.Count() > 0 Then
        StatusText = NativeRuns[0].Status + " · " + Format(NativeRuns[0].FinishedAt, "DF='dd.MM.yyyy HH:mm:ss'");
    Else
        StatusText = "Подключение готово";
    EndIf;
    If ActiveJobId <> "" Then
        If WH_ExchangeUI.ManualIsActive(ActiveJobId) Then
            StatusText = "Выполняется обмен";
            Items.RunNow.Enabled = False;
        Else
            ActiveJobId = "";
        EndIf;
    EndIf;
    If WH_ExchangeUI.IsRunning() Then
        StatusText = "Выполняется обмен";
        Items.RunNow.Enabled = False;
    EndIf;
    If Administrator Then
        Settings = WH_ExchangeUI.Settings(SourceId);
        Origin = "";
        If Settings <> Undefined Then Origin = ?(Settings.secure, "https://", "http://") + Settings.host + ":" + Format(Settings.port, "NG=0"); EndIf;
    EndIf;
EndProcedure

&AtServerNoContext
Function StatusLabel(Value)
    If Value = "ok" Or Value = "applied" Then Return "Завершён";
    ElsIf Value = "failed" Then Return "Ошибка";
    ElsIf Value = "pending" Then Return "Ожидает";
    EndIf;
    Return "В обработке";
EndFunction

&AtServerNoContext
Function ErrorLabel(Value)
    If Value = "" Then Return "";
    ElsIf Value = "CRM_UNAVAILABLE" Then Return "Сайт временно недоступен";
    ElsIf Value = "CRM_HTTP_401" Or Value = "CRM_HTTP_403" Then Return "Проверьте ключ и права подключения";
    ElsIf Value = "EXCHANGE_REJECTED" Then Return "Есть отклонённые сообщения";
    ElsIf Value = "NATIVE_PRINT_RUSSIAN_LOCALE_REQUIRED" Then Return "Для печати документов откройте 1С с русскими региональными настройками";
    ElsIf Value = "NATIVE_PRINT_REMOTE_LIMIT" Then Return "Печатный документ превышает допустимый размер";
    ElsIf Value = "SOURCE_RETIRED" Then Return "Подключение завершено; история сохранена";
    ElsIf Value = "NATIVE_CONTRACT_ANALYTICS_REQUIRED" Then Return "Включите учёт по договорам в настройках 1С";
    ElsIf Value = "CAPABILITIES_MISMATCH" Or Value = "EXCHANGE_PROFILE_MISMATCH" Then Return "Проверьте совместимость подключения";
    EndIf;
    Return "Проверьте подключение и повторите обмен";
EndFunction

&AtServerNoContext
Function KindLabel(Value)
    If Value = "properties" Then Return "Объекты";
    ElsIf Value = "units" Then Return "Помещения";
    ElsIf Value = "tenants" Then Return "Арендаторы";
    ElsIf Value = "leases" Then Return "Договоры";
    ElsIf Value = "meters" Then Return "Приборы";
    ElsIf Value = "accounts" Then Return "Лицевые счета";
    ElsIf Value = "statements" Then Return "Начисления и оплаты";
    ElsIf Value = "readings" Then Return "Показания";
    ElsIf Value = "meter_registrations" Then Return "Новый прибор";
    ElsIf Value = "service_acts" Then Return "Акты работ";
    ElsIf Value = "work_results" Then Return "Принятые работы";
    ElsIf Value = "work_reopened" Then Return "Возврат в работу";
    EndIf;
    Return "Обмен";
EndFunction
