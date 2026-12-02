codeunit 71022 "Carrier Client"
{
    procedure Register(var Parcel: Record Parcel)
    var
        Setup: Record "Tracker Setup";
        Client: HttpClient;
        Content: HttpContent;
        Response: HttpResponseMessage;
        Url: Text;
    begin
        Setup.Get();
        Url := Setup."Carrier Api Url" + '/shipments';
        Client.Post(Url, Content, Response);
    end;
}
