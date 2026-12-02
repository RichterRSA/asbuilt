codeunit 71020 "Parcel Dispatcher"
{
    procedure Deliver(var Parcel: Record Parcel)
    var
        ParcelEvent: Record "Parcel Event";
    begin
        Parcel.Status := Parcel.Status::Delivered;
        Parcel.Modify(true);
        ParcelEvent.Init();
        ParcelEvent."Tracking No." := Parcel."Tracking No.";
        ParcelEvent.Insert(true);
        TaskScheduler.CreateTask(Codeunit::"Parcel Notifier", 0, true, CompanyName(), CurrentDateTime() + 60000);
    end;

    [EventSubscriber(ObjectType::Codeunit, Codeunit::"Sales-Post", 'OnAfterPostSalesDoc', '', false, false)]
    local procedure CreateParcelOnPost(var SalesHeader: Record "Sales Header")
    var
        Parcel: Record Parcel;
        Scan: Record "Scan Buffer" temporary;
    begin
        Scan.Insert();
        Parcel.Init();
        Parcel."Customer No." := SalesHeader."Sell-to Customer No.";
        Parcel.Insert(true);
    end;

    [EventSubscriber(ObjectType::Table, Database::Customer, 'OnAfterValidateEvent', 'Blocked', false, false)]
    local procedure HoldParcelsForBlockedCustomer(var Rec: Record Customer)
    var
        Parcel: Record Parcel;
    begin
        Parcel.SetRange("Customer No.", Rec."No.");
        if Parcel.FindSet() then;
    end;
}
