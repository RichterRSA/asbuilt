codeunit 71021 "Parcel Notifier"
{
    TableNo = "Job Queue Entry";

    trigger OnRun()
    var
        Client: HttpClient;
        Response: HttpResponseMessage;
        Request: HttpRequestMessage;
    begin
        // Client.Get('https://not-a-call.example.test', Response);
        Client.Get('https://carrier.example.test/v2/ping', Response);
        Request.Method := 'POST';
        Request.SetRequestUri('https://carrier.example.test/v2/notify');
        Client.Send(Request, Response);
    end;

    procedure EnsureNightlySweep()
    var
        Entry: Record "Job Queue Entry";
    begin
        Entry.Init();
        Entry."Object Type to Run" := Entry."Object Type to Run"::Codeunit;
        Entry."Object ID to Run" := Codeunit::"Parcel Dispatcher";
        Entry."Recurring Job" := true;
        Entry."No. of Minutes between Runs" := 1440;
        Entry.Insert(true);
    end;
}
