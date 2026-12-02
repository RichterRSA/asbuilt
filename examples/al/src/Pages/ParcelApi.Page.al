page 71010 "Parcel API"
{
    PageType = API;
    APIPublisher = 'gullwing';
    APIGroup = 'tracking';
    APIVersion = 'v1.0';
    EntityName = 'parcel';
    EntitySetName = 'parcels';
    SourceTable = Parcel;
    DeleteAllowed = false;
    DelayedInsert = true;

    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field(trackingNo; Rec."Tracking No.") { }
                field(status; Rec.Status) { }
            }
        }
    }

    [ServiceEnabled]
    procedure MarkDelivered(var ActionContext: WebServiceActionContext)
    var
        Dispatcher: Codeunit "Parcel Dispatcher";
    begin
        Dispatcher.Deliver(Rec);
        ActionContext.SetResultCode(WebServiceActionResultCode::Updated);
    end;

    // [ServiceEnabled]
    procedure NotAnAction()
    begin
    end;
}
