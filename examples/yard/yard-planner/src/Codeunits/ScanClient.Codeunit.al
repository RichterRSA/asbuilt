codeunit 72010 "Scan Client"
{
    procedure Classify(var Container: Record Container)
    var
        Setup: Record "Yard Setup";
        Client: HttpClient;
        Content: HttpContent;
        Response: HttpResponseMessage;
    begin
        Setup.Get();
        Client.Post(Setup."Scanner Api Url" + '/api/ClassifyScan', Content, Response);
        Container.Modify();
    end;

    procedure Ping(): Boolean
    var
        Setup: Record "Yard Setup";
        Client: HttpClient;
        Response: HttpResponseMessage;
    begin
        Setup.Get();
        Client.Get(Setup."Scanner Api Url", Response);
        exit(Response.IsSuccessStatusCode());
    end;
}
